/**
 * withIosPodDeploymentTarget.js
 *
 * Xcode 27 rejects IPHONEOS_DEPLOYMENT_TARGET values below 15.0. Expo SDK 54 /
 * React Native 0.81 use 15.1 as the app deployment target, but several podspecs
 * still declare an older one. CocoaPods copies that version onto every target
 * it generates for the pod, including resource-bundle targets:
 *
 *   RNSVG-RNSVGFilters                         12.4  (react-native-svg)
 *   RNCAsyncStorage-RNCAsyncStorage_resources  13.4  (async-storage, new arch)
 *
 * ReactNativePodsUtils.updateOSDeploymentTarget only rewrites each pod's
 * native_target, so those resource bundles stay below 15.0 and `xcodebuild
 * archive` fails. expo-build-properties ios.deploymentTarget has the same gap:
 * it sets the Podfile platform and the application target, not pod resource
 * bundles.
 *
 * Other installed pods whose spec is below the app target (15.1) are covered
 * by the same loop, whether or not React Native already rewrites the native
 * target: react-native-safe-area-context 12.4, RNReanimated 13.4,
 * RNWorklets 13.4, NitroIap 15.0. RNScreens and the Expo modules are already
 * 15.1. Pods above the app target are left alone.
 *
 * The snippet is injected into the existing post_install hook. CocoaPods
 * rejects a second hook ("Invalid Podfile: Specifying multiple post_install
 * hooks is unsupported"). Injection is idempotent across repeated
 * `expo prebuild --clean` runs.
 */

const fs = require('fs');
const path = require('path');

const IOS_POD_DEPLOYMENT_TARGET_MARKER = '# withIosPodDeploymentTarget';
const DEFAULT_IOS_DEPLOYMENT_TARGET = '15.1';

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
const IOS_POD_DEPLOYMENT_TARGET_SNIPPET = `  ${IOS_POD_DEPLOYMENT_TARGET_MARKER}
  # Raise every pod target, including resource-bundle targets, to at least the
  # app deployment target. Xcode 27 only accepts 15.0 ... 27.x, and the app
  # target (expo-build-properties ios.deploymentTarget, else the Expo SDK 54
  # default) is ${DEFAULT_IOS_DEPLOYMENT_TARGET}.
  raw_target = nil
  if defined?(podfile_properties) && podfile_properties.is_a?(Hash)
    raw_target = podfile_properties['ios.deploymentTarget']
  end
  minimum_ios = raw_target.is_a?(String) && Gem::Version.correct?(raw_target) ? raw_target : '${DEFAULT_IOS_DEPLOYMENT_TARGET}'
  minimum_version = Gem::Version.new(minimum_ios)
  installer.pods_project.targets.each do |target|
    target.build_configurations.each do |config|
      current = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
      current_text = current.is_a?(String) ? current : current.to_s
      current_version = Gem::Version.correct?(current_text) ? Gem::Version.new(current_text) : nil
      if current_version.nil? || current_version < minimum_version
        config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = minimum_ios
      end
    end
  end`;

const POST_INSTALL_RE = /^([ \t]*post_install do \|installer\|)[ \t]*$/m;

/**
 * Insert the deployment-target bump into a Podfile's single post_install hook.
 * Returns the original text when the marker is already present.
 *
 * @param {string} podfile
 * @returns {string}
 */
function patchPodfile(podfile) {
  if (podfile.includes(IOS_POD_DEPLOYMENT_TARGET_MARKER)) {
    return podfile;
  }

  const match = POST_INSTALL_RE.exec(podfile);
  if (match) {
    const blockIndent = match[1].match(/^[ \t]*/)[0] + '  ';
    const indentedSnippet = IOS_POD_DEPLOYMENT_TARGET_SNIPPET.replace(
      /^  /gm,
      blockIndent
    );
    return podfile.replace(POST_INSTALL_RE, `$1\n${indentedSnippet}\n`);
  }

  return (
    podfile.trimEnd() +
    `\n\npost_install do |installer|\n${IOS_POD_DEPLOYMENT_TARGET_SNIPPET}\nend\n`
  );
}

/** @type {import('@expo/config-plugins').ConfigPlugin} */
function withIosPodDeploymentTarget(config) {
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

module.exports = withIosPodDeploymentTarget;
module.exports.patchPodfile = patchPodfile;
module.exports.IOS_POD_DEPLOYMENT_TARGET_MARKER =
  IOS_POD_DEPLOYMENT_TARGET_MARKER;
module.exports.IOS_POD_DEPLOYMENT_TARGET_SNIPPET =
  IOS_POD_DEPLOYMENT_TARGET_SNIPPET;
module.exports.DEFAULT_IOS_DEPLOYMENT_TARGET = DEFAULT_IOS_DEPLOYMENT_TARGET;
