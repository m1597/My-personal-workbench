const { withAndroidManifest, withAppBuildGradle, AndroidConfig } = require('expo/config-plugins')

module.exports = function withMusicLan(config) {
  // Android has no network-security-config syntax for private IPv4 ranges.
  // lan.ts restricts the endpoint, disables redirects and only posts sealed binary packets.
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults)
    app.$['android:usesCleartextTraffic'] = 'true'
    return mod
  })
  if (process.platform !== 'win32') return config
  return withAppBuildGradle(config, (mod) => {
    // Direct Ninja invocations bypass Gradle's max-workers setting on Windows.
    const file = mod.modResults
    if (!file.contents.includes('CMAKE_JOB_POOL_COMPILE=serial')) {
      file.contents = file.contents.replace(
        'defaultConfig {',
        'defaultConfig {\n        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=225", "-DCMAKE_JOB_POOLS=serial=1", "-DCMAKE_JOB_POOL_COMPILE=serial", "-DCMAKE_JOB_POOL_LINK=serial" } }',
      )
    }
    file.contents = file.contents.replace(
      '// extraPackagerArgs = []',
      'extraPackagerArgs = ["--max-workers", "1"]',
    )
    return mod
  })
}
