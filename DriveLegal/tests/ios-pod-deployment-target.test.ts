import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type PodfilePlugin = {
  patchPodfile: (podfile: string) => string;
  IOS_POD_DEPLOYMENT_TARGET_MARKER: string;
  IOS_POD_DEPLOYMENT_TARGET_SNIPPET: string;
  DEFAULT_IOS_DEPLOYMENT_TARGET: string;
};

const {
  DEFAULT_IOS_DEPLOYMENT_TARGET,
  IOS_POD_DEPLOYMENT_TARGET_MARKER,
  IOS_POD_DEPLOYMENT_TARGET_SNIPPET,
  patchPodfile,
} = require("../plugins/withIosPodDeploymentTarget.js") as PodfilePlugin;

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

const FMT_SNIPPET = `    # withFmtXcode26Fix
    installer.pods_project.targets.each do |target|
      next unless target.name == 'fmt'
    end
`;

function postInstallCount(podfile: string) {
  return podfile
    .split("\n")
    .filter((line) => /^[ \t]*post_install do \|installer\|[ \t]*$/.test(line))
    .length;
}

describe("withIosPodDeploymentTarget", () => {
  it("injects the bump into the existing post_install and does not add a second hook", () => {
    const patched = patchPodfile(EXPO_PODFILE);

    expect(postInstallCount(patched)).toBe(1);
    expect(patched).toContain(IOS_POD_DEPLOYMENT_TARGET_MARKER);
    expect(patched).toContain("installer.pods_project.targets.each do |target|");
    expect(patched).toContain(
      "config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']",
    );
    expect(patched).toContain(DEFAULT_IOS_DEPLOYMENT_TARGET);
    expect(patched.indexOf(IOS_POD_DEPLOYMENT_TARGET_MARKER)).toBeLessThan(
      patched.indexOf("react_native_post_install("),
    );

    const markerLine = patched
      .split("\n")
      .find((line) => line.includes(IOS_POD_DEPLOYMENT_TARGET_MARKER));
    expect(markerLine?.startsWith("    # withIosPodDeploymentTarget")).toBe(
      true,
    );
  });

  it("stays inside the fmt plugin's post_install hook", () => {
    const withFmt = EXPO_PODFILE.replace(
      "  post_install do |installer|\n",
      `  post_install do |installer|\n${FMT_SNIPPET}`,
    );

    const patched = patchPodfile(withFmt);

    expect(postInstallCount(patched)).toBe(1);
    expect(patched).toContain("# withFmtXcode26Fix");
    expect(patched).toContain(IOS_POD_DEPLOYMENT_TARGET_MARKER);
  });

  it("is idempotent", () => {
    const once = patchPodfile(EXPO_PODFILE);
    const twice = patchPodfile(once);

    expect(twice).toBe(once);
    expect(twice.split(IOS_POD_DEPLOYMENT_TARGET_MARKER)).toHaveLength(2);
  });

  it("appends one post_install hook when the Podfile has none", () => {
    const bare = "platform :ios, '15.1'\ntarget 'DriveLegal' do\nend\n";
    const patched = patchPodfile(bare);

    expect(postInstallCount(patched)).toBe(1);
    expect(patched).toContain(IOS_POD_DEPLOYMENT_TARGET_SNIPPET);
    expect(patched.trimEnd().endsWith("end")).toBe(true);
  });

  it("raises every pod target below the app deployment target and leaves higher targets", () => {
    const targets = {
      "RNSVG-RNSVGFilters": "12.4",
      "RNCAsyncStorage-RNCAsyncStorage_resources": "13.4",
      "react-native-safe-area-context": "12.4",
      RNReanimated: "13.4",
      RNWorklets: "13.4",
      NitroIap: "15.0",
      RNScreens: "15.1",
      ExpoFileSystem: "15.1",
      "some-future-pod": "16.0",
      "float-trap": "15.10",
      "missing-setting": null,
      inherited: "$(inherited)",
    };

    const result = runDeploymentSnippet(targets, {
      "ios.deploymentTarget": "15.1",
    });

    expect(result["RNSVG-RNSVGFilters"]).toBe("15.1");
    expect(result["RNCAsyncStorage-RNCAsyncStorage_resources"]).toBe("15.1");
    expect(result["react-native-safe-area-context"]).toBe("15.1");
    expect(result.RNReanimated).toBe("15.1");
    expect(result.RNWorklets).toBe("15.1");
    expect(result.NitroIap).toBe("15.1");
    expect(result.RNScreens).toBe("15.1");
    expect(result.ExpoFileSystem).toBe("15.1");
    expect(result["some-future-pod"]).toBe("16.0");
    expect(result["float-trap"]).toBe("15.10");
    expect(result["missing-setting"]).toBe("15.1");
    expect(result.inherited).toBe("15.1");
  });

  it("follows a higher app deployment target from Podfile.properties", () => {
    const result = runDeploymentSnippet(
      {
        "RNSVG-RNSVGFilters": "12.4",
        RNScreens: "15.1",
        "already-higher": "16.2",
      },
      { "ios.deploymentTarget": "16.0" },
    );

    expect(result["RNSVG-RNSVGFilters"]).toBe("16.0");
    expect(result.RNScreens).toBe("16.0");
    expect(result["already-higher"]).toBe("16.2");
  });

  it("falls back to 15.1 when the app deployment target is unset", () => {
    const result = runDeploymentSnippet(
      { "RNSVG-RNSVGFilters": "12.4", RNScreens: "15.1" },
      {},
    );

    expect(result["RNSVG-RNSVGFilters"]).toBe("15.1");
    expect(result.RNScreens).toBe("15.1");
  });
});

function runDeploymentSnippet(
  targets: Record<string, string | null>,
  podfileProperties: Record<string, string>,
) {
  const ruby = `require 'json'

podfile_properties = JSON.parse(${JSON.stringify(JSON.stringify(podfileProperties))})

class FakeConfig
  attr_accessor :build_settings
  def initialize(settings)
    @build_settings = settings
  end
end

class FakeTarget
  attr_accessor :name, :build_configurations
  def initialize(name, version)
    settings = {}
    settings['IPHONEOS_DEPLOYMENT_TARGET'] = version unless version.nil?
    @name = name
    @build_configurations = [FakeConfig.new(settings)]
  end
end

class FakeProject
  attr_accessor :targets
  def initialize(targets)
    @targets = targets
  end
end

class FakeInstaller
  attr_accessor :pods_project
  def initialize(project)
    @pods_project = project
  end
end

targets = JSON.parse(${JSON.stringify(JSON.stringify(targets))})
installer = FakeInstaller.new(
  FakeProject.new(targets.map { |name, version| FakeTarget.new(name, version) })
)

${IOS_POD_DEPLOYMENT_TARGET_SNIPPET}

result = {}
installer.pods_project.targets.each do |target|
  result[target.name] = target.build_configurations[0].build_settings['IPHONEOS_DEPLOYMENT_TARGET']
end
puts JSON.generate(result)
`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pod-deployment-"));
  const scriptPath = path.join(dir, "bump.rb");
  fs.writeFileSync(scriptPath, ruby);
  try {
    const stdout = execFileSync("ruby", [scriptPath], { encoding: "utf8" });
    return JSON.parse(stdout) as Record<string, string>;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
