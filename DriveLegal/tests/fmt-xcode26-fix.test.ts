import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type FmtPlugin = {
  patchPodfile: (podfile: string) => string;
  FMT_XCODE26_MARKER: string;
  FMT_XCODE26_SNIPPET: string;
};

const { FMT_XCODE26_MARKER, FMT_XCODE26_SNIPPET, patchPodfile } =
  require("../plugins/withFmtXcode26Fix.js") as FmtPlugin;

const EXPO_PODFILE = `require 'json'
podfile_properties = JSON.parse(File.read(File.join(__dir__, 'Podfile.properties.json'))) rescue {}

platform :ios, podfile_properties['ios.deploymentTarget'] || '15.1'

target 'DriveLegal' do
  use_expo_modules!

  post_install do |installer|
    react_native_post_install(
      installer,
      config[:reactNativePath],
      :mac_catalyst_enabled => false,
      :ccache_enabled => ccache_enabled?(podfile_properties),
    )
  end
end
`;

const FMT_11_0_2_GUARD = `#elif defined(__apple_build_version__) && __apple_build_version__ < 14000029L
#  define FMT_USE_CONSTEVAL 0  // consteval is broken in Apple clang < 14.
`;

const GLOG_SUPPORT_MODULEMAP = "Target Support Files/glog/glog.modulemap";
const GLOG_PUBLIC_MODULEMAP = "Headers/Public/glog/glog.modulemap";
const FMT_MODULEMAP = "Target Support Files/fmt/fmt.modulemap";

// CocoaPods 1.16 Generator::ModuleMap output for glog (DEFINES_MODULE = YES,
// no custom module map). One leading space is what strip_heredoc emits.
const COCOAPODS_GLOG_MODULEMAP = `module glog {
 umbrella header "glog-umbrella.h"

 export *
 module * { export * }
}
`;

const REWRITTEN_GLOG_MODULEMAP = `module glog {
  umbrella header "glog-umbrella.h"
  exclude header "glog/log_severity.h"
  exclude header "glog/vlog_is_on.h"
  export *
}
`;

function postInstallCount(podfile: string) {
  return podfile
    .split("\n")
    .filter((line) => /^[ \t]*post_install do \|installer\|[ \t]*$/.test(line))
    .length;
}

describe("withFmtXcode26Fix", () => {
  it("injects explicit-module settings into the existing post_install", () => {
    const patched = patchPodfile(EXPO_PODFILE);

    expect(postInstallCount(patched)).toBe(1);
    expect(patched).toContain(FMT_XCODE26_MARKER);
    expect(patched).toContain(
      "build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'",
    );
    expect(patched).toContain(
      "build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'",
    );
    expect(patched).toContain("installer.pods_project.targets.each");
    expect(patched).toContain("user_project.native_targets.each");
    expect(patched).not.toContain("next unless target.name == 'fmt'");
    expect(patched).toContain("glog.modulemap");
    expect(patched).toContain("File.exist?(glog_modulemap)");
    expect(patched).toContain('exclude header "glog/log_severity.h"');
    expect(patched).toContain('exclude header "glog/vlog_is_on.h"');
    expect(patched).not.toContain("build_settings['DEFINES_MODULE'] = 'NO'");
    expect(patched.indexOf(FMT_XCODE26_MARKER)).toBeLessThan(
      patched.indexOf("react_native_post_install("),
    );

    const markerLine = patched
      .split("\n")
      .find((line) => line.includes(FMT_XCODE26_MARKER));
    expect(markerLine?.startsWith("    # withFmtXcode26Fix")).toBe(true);
  });

  it("is idempotent and appends one hook when the Podfile has none", () => {
    const once = patchPodfile(EXPO_PODFILE);
    const twice = patchPodfile(once);

    expect(twice).toBe(once);
    expect(twice.split(FMT_XCODE26_MARKER)).toHaveLength(2);

    const bare = "platform :ios, '15.1'\ntarget 'DriveLegal' do\nend\n";
    const appended = patchPodfile(bare);
    expect(postInstallCount(appended)).toBe(1);
    expect(appended).toContain(FMT_XCODE26_SNIPPET);
    expect(appended.trimEnd().endsWith("end")).toBe(true);
  });

  it("produces a Podfile that passes ruby -c", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fmt-podfile-"));
    const podfilePath = path.join(dir, "Podfile");
    fs.writeFileSync(podfilePath, patchPodfile(EXPO_PODFILE));
    try {
      execFileSync("ruby", ["-c", podfilePath], { encoding: "utf8" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("disables explicit modules on every pod target and on the app project and targets", () => {
    const result = runSnippet({
      podsProject: { SWIFT_ENABLE_EXPLICIT_MODULES: "YES" },
      podsTargets: {
        glog: { SWIFT_ENABLE_EXPLICIT_MODULES: "YES" },
        fmt: {},
        "RCT-Folly": {
          SWIFT_ENABLE_EXPLICIT_MODULES: "YES",
          CLANG_ENABLE_EXPLICIT_MODULES: "YES",
        },
        "RNSVG-RNSVGFilters": {},
      },
      userProjects: [
        {
          path: "/app/ios/DriveLegal.xcodeproj",
          project: { SWIFT_ENABLE_EXPLICIT_MODULES: "YES" },
          targets: {
            DriveLegal: {
              SWIFT_ENABLE_EXPLICIT_MODULES: "YES",
              CLANG_ENABLE_EXPLICIT_MODULES: "YES",
            },
            DriveLegalTests: {},
          },
        },
      ],
    });

    expect(result.podsProject).toMatchObject({
      SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
      CLANG_ENABLE_EXPLICIT_MODULES: "NO",
    });
    for (const name of ["glog", "fmt", "RCT-Folly", "RNSVG-RNSVGFilters"]) {
      expect(result.podsTargets[name]).toMatchObject({
        SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
        CLANG_ENABLE_EXPLICIT_MODULES: "NO",
      });
    }
    expect(result.userProjects).toHaveLength(1);
    expect(result.userProjects[0]?.project).toMatchObject({
      SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
      CLANG_ENABLE_EXPLICIT_MODULES: "NO",
    });
    expect(result.userProjects[0]?.targets.DriveLegal).toMatchObject({
      SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
      CLANG_ENABLE_EXPLICIT_MODULES: "NO",
    });
    expect(result.userProjects[0]?.targets.DriveLegalTests).toMatchObject({
      SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
      CLANG_ENABLE_EXPLICIT_MODULES: "NO",
    });
    expect(result.podsSaveCount).toBe(1);
    expect(result.userProjects[0]?.saveCount).toBe(1);
    expect(result.fmtBaseH).toBeNull();
  });

  it("saves a shared app project once when two aggregate targets point at it", () => {
    const project = {
      path: "/app/ios/DriveLegal.xcodeproj",
      project: {},
      targets: { DriveLegal: {} },
    };
    const result = runSnippet({
      podsProject: {},
      podsTargets: { glog: {} },
      userProjects: [project, project],
    });

    expect(result.userProjects).toHaveLength(1);
    expect(result.userProjects[0]?.saveCount).toBe(1);
  });

  it("patches the fmt 11.0.2 consteval guard once", () => {
    const first = runSnippet({
      podsProject: {},
      podsTargets: { fmt: {} },
      userProjects: [],
      fmtHeader: `before\n${FMT_11_0_2_GUARD}after\n`,
    });
    expect(first.fmtBaseH).toContain("withFmtXcode26Fix consteval workaround");
    expect(first.fmtBaseH).not.toContain("__apple_build_version__ < 14000029L");

    const second = runSnippet({
      podsProject: {},
      podsTargets: { fmt: {} },
      userProjects: [],
      fmtHeader: first.fmtBaseH ?? "",
    });
    expect(second.fmtBaseH).toBe(first.fmtBaseH);
  });

  it("leaves an fmt header alone when the 11.0.2 guard is absent", () => {
    const header = "#define FMT_USE_CONSTEVAL 1\n";
    const result = runSnippet({
      podsProject: {},
      podsTargets: { fmt: {} },
      userProjects: [],
      fmtHeader: header,
    });
    expect(result.fmtBaseH).toBe(header);
  });

  it("rewrites an existing CocoaPods glog.modulemap and keeps DEFINES_MODULE", () => {
    const fmtModulemap =
      'module fmt {\n  umbrella header "fmt-umbrella.h"\n  export *\n  module * { export * }\n}\n';
    const first = runSnippet({
      podsProject: {},
      podsTargets: { glog: { DEFINES_MODULE: "YES" } },
      userProjects: [],
      modulemaps: {
        [GLOG_SUPPORT_MODULEMAP]: COCOAPODS_GLOG_MODULEMAP,
        [GLOG_PUBLIC_MODULEMAP]: COCOAPODS_GLOG_MODULEMAP,
        [FMT_MODULEMAP]: fmtModulemap,
      },
    });

    expect(first.glogModulemaps[GLOG_SUPPORT_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
    expect(first.glogModulemaps[GLOG_PUBLIC_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
    expect(first.fmtModulemap).toBe(fmtModulemap);
    expect(first.podsTargets.glog).toMatchObject({
      DEFINES_MODULE: "YES",
      SWIFT_ENABLE_EXPLICIT_MODULES: "NO",
      CLANG_ENABLE_EXPLICIT_MODULES: "NO",
    });

    const second = runSnippet({
      podsProject: {},
      podsTargets: { glog: { DEFINES_MODULE: "YES" } },
      userProjects: [],
      modulemaps: {
        [GLOG_SUPPORT_MODULEMAP]:
          first.glogModulemaps[GLOG_SUPPORT_MODULEMAP] ?? "",
        [GLOG_PUBLIC_MODULEMAP]:
          first.glogModulemaps[GLOG_PUBLIC_MODULEMAP] ?? "",
      },
    });
    expect(second.glogModulemaps[GLOG_SUPPORT_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
    expect(second.glogModulemaps[GLOG_PUBLIC_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
  });

  it("rewrites the public glog.modulemap through its symlink to Target Support Files", () => {
    const result = runSnippet({
      podsProject: {},
      podsTargets: { glog: { DEFINES_MODULE: "YES" } },
      userProjects: [],
      modulemaps: {
        [GLOG_SUPPORT_MODULEMAP]: COCOAPODS_GLOG_MODULEMAP,
      },
      symlinks: {
        [GLOG_PUBLIC_MODULEMAP]:
          "../../../Target Support Files/glog/glog.modulemap",
      },
    });

    expect(result.glogPublicModulemapIsSymlink).toBe(true);
    expect(result.glogModulemaps[GLOG_SUPPORT_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
    expect(result.glogModulemaps[GLOG_PUBLIC_MODULEMAP]).toBe(
      REWRITTEN_GLOG_MODULEMAP,
    );
    expect(result.podsTargets.glog?.DEFINES_MODULE).toBe("YES");
  });

  it("leaves a missing glog.modulemap untouched", () => {
    const result = runSnippet({
      podsProject: {},
      podsTargets: { glog: { DEFINES_MODULE: "YES" } },
      userProjects: [],
    });

    expect(result.glogModulemaps[GLOG_SUPPORT_MODULEMAP]).toBeNull();
    expect(result.glogModulemaps[GLOG_PUBLIC_MODULEMAP]).toBeNull();
    expect(result.glogPublicModulemapIsSymlink).toBe(false);
    expect(result.fmtModulemap).toBeNull();
    expect(result.podsTargets.glog?.DEFINES_MODULE).toBe("YES");
  });

  it("leaves textual and framework glog module maps untouched", () => {
    const textual = `module glog {
  textual header "log_severity.h"
  textual header "logging.h"
  textual header "raw_logging.h"
  textual header "stl_logging.h"
  textual header "vlog_is_on.h"
  export *
}
`;
    const framework = `framework module glog {
  umbrella header "glog-umbrella.h"

  export *
  module * { export * }
}
`;
    const result = runSnippet({
      podsProject: {},
      podsTargets: { glog: { DEFINES_MODULE: "YES" } },
      userProjects: [],
      modulemaps: {
        [GLOG_SUPPORT_MODULEMAP]: textual,
        [GLOG_PUBLIC_MODULEMAP]: framework,
      },
    });

    expect(result.glogModulemaps[GLOG_SUPPORT_MODULEMAP]).toBe(textual);
    expect(result.glogModulemaps[GLOG_PUBLIC_MODULEMAP]).toBe(framework);
    expect(result.podsTargets.glog?.DEFINES_MODULE).toBe("YES");
  });
});

type Settings = Record<string, string>;

function runSnippet(input: {
  podsProject: Settings;
  podsTargets: Record<string, Settings>;
  userProjects: Array<{
    path: string;
    project: Settings;
    targets: Record<string, Settings>;
  }>;
  fmtHeader?: string;
  modulemaps?: Record<string, string>;
  symlinks?: Record<string, string>;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fmt-xcode26-"));
  if (input.fmtHeader !== undefined) {
    const headerDir = path.join(dir, "fmt", "include", "fmt");
    fs.mkdirSync(headerDir, { recursive: true });
    fs.writeFileSync(path.join(headerDir, "base.h"), input.fmtHeader);
  }
  for (const [relative, contents] of Object.entries(input.modulemaps ?? {})) {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }
  for (const [relative, target] of Object.entries(input.symlinks ?? {})) {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.symlinkSync(target, full);
  }

  const ruby = `require 'json'

class FakeConfig
  attr_accessor :build_settings
  def initialize(settings)
    @build_settings = settings
  end
end

class FakeTarget
  attr_accessor :name, :build_configurations
  def initialize(name, settings)
    @name = name
    @build_configurations = [FakeConfig.new(settings)]
  end
end

class FakeProject
  attr_accessor :path, :targets, :native_targets, :build_configurations, :save_count
  def initialize(path, targets, native_targets, project_settings)
    @path = path
    @targets = targets
    @native_targets = native_targets
    @build_configurations = [FakeConfig.new(project_settings)]
    @save_count = 0
  end
  def save
    @save_count += 1
  end
end

class FakeAggregate
  attr_accessor :user_project
  def initialize(project)
    @user_project = project
  end
end

class FakeSandbox
  attr_accessor :root
  def initialize(root)
    @root = root
  end
end

class FakeInstaller
  attr_accessor :pods_project, :aggregate_targets, :sandbox
  def initialize(pods_project, aggregate_targets, sandbox)
    @pods_project = pods_project
    @aggregate_targets = aggregate_targets
    @sandbox = sandbox
  end
end

payload = JSON.parse(${JSON.stringify(JSON.stringify(input))})
user_projects = {}
aggregates = payload['userProjects'].map do |spec|
  user_projects[spec['path']] ||= FakeProject.new(
    spec['path'],
    [],
    spec['targets'].map { |name, settings| FakeTarget.new(name, settings) },
    spec['project']
  )
  FakeAggregate.new(user_projects[spec['path']])
end

pods_project = FakeProject.new(
  'Pods.xcodeproj',
  payload['podsTargets'].map { |name, settings| FakeTarget.new(name, settings) },
  [],
  payload['podsProject']
)
installer = FakeInstaller.new(pods_project, aggregates, FakeSandbox.new(${JSON.stringify(dir)}))

${FMT_XCODE26_SNIPPET}

pods_targets = {}
pods_project.targets.each do |target|
  pods_targets[target.name] = target.build_configurations[0].build_settings
end
result = {
  'podsProject' => pods_project.build_configurations[0].build_settings,
  'podsTargets' => pods_targets,
  'podsSaveCount' => pods_project.save_count,
  'userProjects' => user_projects.values.map { |project|
    targets = {}
    project.native_targets.each do |target|
      targets[target.name] = target.build_configurations[0].build_settings
    end
    {
      'path' => project.path,
      'project' => project.build_configurations[0].build_settings,
      'targets' => targets,
      'saveCount' => project.save_count,
    }
  }
}
header = File.join(${JSON.stringify(dir)}, 'fmt', 'include', 'fmt', 'base.h')
result['fmtBaseH'] = File.exist?(header) ? File.read(header) : nil
glog_modulemaps = {}
[
  'Target Support Files/glog/glog.modulemap',
  'Headers/Public/glog/glog.modulemap',
].each do |relative|
  full = File.join(${JSON.stringify(dir)}, relative)
  glog_modulemaps[relative] = File.exist?(full) ? File.read(full) : nil
end
result['glogModulemaps'] = glog_modulemaps
public_modulemap = File.join(${JSON.stringify(dir)}, 'Headers/Public/glog/glog.modulemap')
result['glogPublicModulemapIsSymlink'] = File.symlink?(public_modulemap)
fmt_modulemap = File.join(${JSON.stringify(dir)}, 'Target Support Files/fmt/fmt.modulemap')
result['fmtModulemap'] = File.exist?(fmt_modulemap) ? File.read(fmt_modulemap) : nil
puts JSON.generate(result)
`;

  const scriptPath = path.join(dir, "snippet.rb");
  fs.writeFileSync(scriptPath, ruby);
  try {
    const stdout = execFileSync("ruby", [scriptPath], { encoding: "utf8" });
    return JSON.parse(stdout) as {
      podsProject: Settings;
      podsTargets: Record<string, Settings>;
      podsSaveCount: number;
      userProjects: Array<{
        path: string;
        project: Settings;
        targets: Record<string, Settings>;
        saveCount: number;
      }>;
      fmtBaseH: string | null;
      glogModulemaps: Record<string, string | null>;
      glogPublicModulemapIsSymlink: boolean;
      fmtModulemap: string | null;
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
