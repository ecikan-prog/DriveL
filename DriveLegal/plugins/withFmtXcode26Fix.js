/**
 * withFmtXcode26Fix.js
 *
 * Keeps the React Native 0.81.5 from-source iOS build compiling on Xcode 26+
 * and Xcode 27.2.
 *
 * Root causes:
 * 1) Xcode 26 changed the default for SWIFT_ENABLE_EXPLICIT_MODULES to YES.
 *    Xcode 27.2 also builds Clang explicit modules (CLANG_ENABLE_EXPLICIT_MODULES).
 *    Explicit module builds compile each pod module map to a PCM.
 * 2) glog's public logging.h includes glog/log_severity.h and
 *    glog/vlog_is_on.h inside `namespace google { ... }`. Clang accepts that
 *    as a textual include, but rejects it when those headers are submodules
 *    (`import of module 'glog.glog.log_severity' appears within namespace
 *    'google'`). Two builds hit this:
 *    - Xcode 27.2 emits an explicit PCM in SwiftExplicitDependencyGeneratePcm.
 *    - NitroModules (react-native-nitro-modules 0.37) includes
 *      <glog/logging.h> from Swift. SwiftCompile then builds the glog Clang
 *      module and fails with "could not build module 'glog'" /
 *      "could not build Objective-C module 'NitroModules'". Turning explicit
 *      modules off does not stop that import.
 *    React Native 0.81.5's glog podspec keeps DEFINES_MODULE = YES and ships
 *    no module map, so CocoaPods writes an umbrella map with
 *    `module * { export * }` at Target Support Files/glog/glog.modulemap and
 *    symlinks Headers/Public/glog/glog.modulemap to it. React Native 0.84
 *    marks those headers textual in a custom module map. This plugin rewrites
 *    the generated map instead: exclude the two headers so they stay textual
 *    includes, and leave DEFINES_MODULE = YES so Swift can still resolve glog.
 * 3) Apple Clang in Xcode 26.4+ rejects fmt 11.0.2 consteval checks in base.h.
 *    That failure is a header bug, not a module-map bug, and still needs the
 *    source patch below.
 *
 * React Native 0.81.5 applies SWIFT_ENABLE_EXPLICIT_MODULES=NO only when NOT
 * building React Native from source (see react_native_post_install in
 * scripts/react_native_pods.rb). This project sets buildReactNativeFromSource,
 * so that branch is skipped. The previous workaround set the Swift flag on the
 * fmt target only, which left the app target and glog on the Xcode 27 default.
 *
 * Fix: in the single Podfile post_install hook, set both explicit-module
 * settings to NO on every Pods target, the Pods project, and the app project
 * and its targets, and rewrite the generated glog umbrella module map.
 * A missing module map is left untouched. So is a framework module map, and
 * a map that does not use the CocoaPods `module * { export * }` umbrella
 * (including React Native 0.84's textual map). fmt's consteval patch stays.
 *
 * CocoaPods does not allow multiple post_install hooks. The snippet is
 * injected into the existing hook when one is present. Injection is
 * idempotent across repeated expo prebuild --clean runs.
 */

const fs = require('fs');
const path = require('path');

const FMT_XCODE26_MARKER = '# withFmtXcode26Fix';

function resolveWithDangerousMod() {
  for (const request of ['@expo/config-plugins', 'expo/config-plugins']) {
    try {
      const mod = require(request);
      if (typeof mod.withDangerousMod === 'function') {
        return mod.withDangerousMod;
      }
    } catch (error) {
      if (
        error?.code !== 'MODULE_NOT_FOUND' ||
        !error.message.includes(`'${request}'`)
      ) {
        throw error;
      }
    }
  }

  // EXConstants loads app config during native builds, where the standalone
  // config-plugins package may not be resolvable. In that context this plugin
  // only needs to load safely; the Podfile mutation is only needed during
  // prebuild when config-plugins is available.
  return (config) => config;
}

// Lines inserted at the top of the existing post_install block body.
// Every line starts with two spaces so the caller can reindent the block.
const FMT_XCODE26_SNIPPET = `  ${FMT_XCODE26_MARKER}
  # Xcode 26+ defaults SWIFT_ENABLE_EXPLICIT_MODULES to YES, and Xcode 27.2
  # also emits Clang explicit PCMs. glog's logging.h includes
  # glog/log_severity.h inside namespace google, which Clang rejects while
  # building that PCM (SwiftExplicitDependencyGeneratePcm). React Native
  # 0.81.5 only disables the Swift flag when not building from source.
  # Turn both explicit-module switches off everywhere they can schedule that
  # PCM. Implicit modules stay on.
  disable_explicit_modules = lambda do |build_settings|
    build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'
    build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'
  end

  installer.pods_project.build_configurations.each do |config|
    disable_explicit_modules.call(config.build_settings)
  end
  installer.pods_project.targets.each do |target|
    target.build_configurations.each do |config|
      disable_explicit_modules.call(config.build_settings)
    end
  end
  installer.pods_project.save

  installer.aggregate_targets.map(&:user_project).uniq(&:path).each do |user_project|
    user_project.build_configurations.each do |config|
      disable_explicit_modules.call(config.build_settings)
    end
    user_project.native_targets.each do |target|
      target.build_configurations.each do |config|
        disable_explicit_modules.call(config.build_settings)
      end
    end
    user_project.save
  end

  # CocoaPods writes the real glog.modulemap under Target Support Files and
  # symlinks Headers/Public/glog/glog.modulemap at it. The wildcard submodule
  # line (module * { export * }) turns glog/log_severity.h and
  # glog/vlog_is_on.h into submodules. Exclude them so the namespaced includes
  # stay textual, matching the React Native 0.84 module map, and keep
  # DEFINES_MODULE = YES. Rewrite each real file once. A missing map, a
  # framework module, or a map without the generated umbrella wildcard is
  # left untouched.
  glog_modulemap_seen = {}
  [
    File.join(installer.sandbox.root.to_s, 'Target Support Files', 'glog', 'glog.modulemap'),
    File.join(installer.sandbox.root.to_s, 'Headers', 'Public', 'glog', 'glog.modulemap'),
  ].each do |glog_modulemap|
    next unless File.exist?(glog_modulemap)
    real_glog_modulemap = File.realpath(glog_modulemap)
    next if glog_modulemap_seen[real_glog_modulemap]
    glog_modulemap_seen[real_glog_modulemap] = true
    glog_modulemap_contents = File.read(real_glog_modulemap)
    next unless glog_modulemap_contents.include?('umbrella header "glog-umbrella.h"')
    next unless glog_modulemap_contents.include?('module * { export * }')
    next if glog_modulemap_contents.include?('framework module')
    File.write(real_glog_modulemap, <<~MODULEMAP)
      module glog {
        umbrella header "glog-umbrella.h"
        exclude header "glog/log_severity.h"
        exclude header "glog/vlog_is_on.h"
        export *
      }
      MODULEMAP
  end

  # Patch fmt 11.0.2 for Xcode 26.4+ consteval failure:
  # format-inl.h/base.h errors such as "call to consteval function is not a
  # constant expression" while compiling fmt/src/format.cc.
  # Idempotent: only patch once, and only if the exact 11.0.2 guard text exists.
  fmt_base_h_path = File.join(installer.sandbox.root.to_s, 'fmt', 'include', 'fmt', 'base.h')
  if File.exist?(fmt_base_h_path)
    fmt_base_h = File.read(fmt_base_h_path)
    patch_marker = 'withFmtXcode26Fix consteval workaround'
    unless fmt_base_h.include?(patch_marker)
      from = "#elif defined(__apple_build_version__) && __apple_build_version__ < 14000029L\\n#  define FMT_USE_CONSTEVAL 0  // consteval is broken in Apple clang < 14."
      to = "#elif defined(__apple_build_version__)\\n#  define FMT_USE_CONSTEVAL 0  // #{patch_marker} for Xcode 26.4 + fmt 11.0.2"
      if fmt_base_h.include?(from)
        fmt_base_h.sub!(from, to)
        File.write(fmt_base_h_path, fmt_base_h)
      end
    end
  end`;

const POST_INSTALL_RE = /^([ \t]*post_install do \|installer\|)[ \t]*$/m;

/**
 * Insert the Xcode 26/27 workaround into a Podfile's single post_install hook.
 * Returns the original text when the marker is already present.
 *
 * @param {string} podfile
 * @returns {string}
 */
function patchPodfile(podfile) {
  if (podfile.includes(FMT_XCODE26_MARKER)) {
    return podfile;
  }

  const match = POST_INSTALL_RE.exec(podfile);
  if (match) {
    const blockIndent = match[1].match(/^[ \t]*/)[0] + '  ';
    const indentedSnippet = FMT_XCODE26_SNIPPET.replace(/^  /gm, blockIndent);
    return podfile.replace(POST_INSTALL_RE, `$1\n${indentedSnippet}\n`);
  }

  return (
    podfile.trimEnd() +
    `\n\npost_install do |installer|\n${FMT_XCODE26_SNIPPET}\nend\n`
  );
}

/** @type {import('@expo/config-plugins').ConfigPlugin} */
function withFmtXcode26Fix(config) {
  const withDangerousMod = resolveWithDangerousMod();
  return withDangerousMod(config, [
    'ios',
    (modConfig) => {
      const podfilePath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'Podfile'
      );
      const podfile = fs.readFileSync(podfilePath, 'utf8');
      const patched = patchPodfile(podfile);
      if (patched !== podfile) {
        fs.writeFileSync(podfilePath, patched, 'utf8');
      }
      return modConfig;
    },
  ]);
}

module.exports = withFmtXcode26Fix;
module.exports.patchPodfile = patchPodfile;
module.exports.FMT_XCODE26_MARKER = FMT_XCODE26_MARKER;
module.exports.FMT_XCODE26_SNIPPET = FMT_XCODE26_SNIPPET;
