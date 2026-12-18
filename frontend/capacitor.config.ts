import type { CapacitorConfig } from '@capacitor/cli';

const devServerUrl = process.env.CAPACITOR_DEV_SERVER_URL?.trim();

const config: CapacitorConfig = {
  appId: 'com.readverse.app',
  appName: 'PageSail',
  webDir: 'dist',
  server: {
    androidScheme: 'http',
  },
};

if (devServerUrl) {
  config.server = {
    ...config.server,
    url: devServerUrl,
    cleartext: true,
  };
}

export default config;
