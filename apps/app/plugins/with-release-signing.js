// Signs Android release builds with the upload keystore when the release workflow provides it
// (TESEO_KEYSTORE_PATH and friends, see docs/releasing.md). Without those variables a release
// build stays signed with the debug key, which is fine for local testing.
const { withAppBuildGradle } = require('expo/config-plugins');

const MARKER = '// teseo: release signing';

const RELEASE_CONFIG = `
        ${MARKER}
        release {
            if (System.getenv('TESEO_KEYSTORE_PATH')) {
                storeFile file(System.getenv('TESEO_KEYSTORE_PATH'))
                storePassword System.getenv('TESEO_KEYSTORE_PASSWORD')
                keyAlias System.getenv('TESEO_KEY_ALIAS')
                keyPassword System.getenv('TESEO_KEY_PASSWORD')
            }
        }`;

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    let gradle = cfg.modResults.contents;
    if (gradle.includes(MARKER)) return cfg;

    const signingConfigs = /signingConfigs\s*\{/;
    const releaseSigning =
      /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/;
    if (!signingConfigs.test(gradle) || !releaseSigning.test(gradle)) {
      throw new Error('with-release-signing: android/app/build.gradle no longer has the expected layout');
    }

    gradle = gradle.replace(signingConfigs, (m) => `${m}${RELEASE_CONFIG}`);
    gradle = gradle.replace(
      releaseSigning,
      "$1signingConfig System.getenv('TESEO_KEYSTORE_PATH') ? signingConfigs.release : signingConfigs.debug",
    );
    cfg.modResults.contents = gradle;
    return cfg;
  });
};
