// Installed Android apps refuse plain http:// by default. Allow it only when the LIMS server address
// itself is http:// (testing on the local network). With an https:// address nothing is changed.
// A Play Store build (EAS profile "production") must use a public https:// address.
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = function withLanHttp(config) {
  const server = process.env.EXPO_PUBLIC_API_URL || '';
  if (process.env.EAS_BUILD_PROFILE === 'production' && !server.startsWith('https://')) {
    throw new Error(
      'Play Store build stopped: set build.production.env.EXPO_PUBLIC_API_URL in eas.json to the live https:// LIMS server address.'
    );
  }
  if (!server.startsWith('http://')) return config;
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$['android:usesCleartextTraffic'] = 'true';
    return cfg;
  });
};
