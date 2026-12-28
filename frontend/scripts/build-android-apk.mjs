import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAndroidAssetsSync } from './verify-android-sync.mjs';

const frontendDir = fileURLToPath(new URL('../', import.meta.url));
const androidDir = join(frontendDir, 'android');
const variant = process.argv[2];
if (variant !== 'debug' && variant !== 'release') {
  console.error('Choose the debug or release APK variant.');
  process.exit(1);
}
const rawUrl = process.env.READVERSE_RELEASE_API_URL?.trim();

let apiUrl;
try {
  apiUrl = new URL(rawUrl);
} catch {
  console.error('Set READVERSE_RELEASE_API_URL to the reachable HTTPS backend origin before building an Android APK.');
  process.exit(1);
}
if (
  apiUrl.protocol !== 'https:' ||
  !apiUrl.hostname ||
  ['localhost', '127.0.0.1', '10.0.2.2'].includes(apiUrl.hostname) ||
  apiUrl.username || apiUrl.password || apiUrl.pathname !== '/' || apiUrl.search || apiUrl.hash
) {
  console.error('READVERSE_RELEASE_API_URL must be an HTTPS origin, for example https://api.example.com (without /api).');
  process.exit(1);
}

if (variant === 'release' && !existsSync(join(androidDir, 'keystore.properties'))) {
  console.error('Signed release requires android/keystore.properties and its keystore. Use build:android:apk for an installable debug APK.');
  process.exit(1);
}

const buildEnv = {
  ...process.env,
  VITE_API_BASE_URL: apiUrl.origin,
  VITE_DEVICE_UUID: '',
  CAPACITOR_DEV_SERVER_URL: '',
  ...(process.env.READVERSE_JAVA_HOME ? { JAVA_HOME: process.env.READVERSE_JAVA_HOME } : {}),
};

const run = (label, command, args, cwd, env = buildEnv) => {
  console.log(`[Android APK] ${label}`);
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) {
    console.error(`[Android APK] ${label}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
};

run('TypeScript check', process.execPath, [join(frontendDir, 'node_modules/typescript/bin/tsc'), '--noEmit'], frontendDir);
run('Web assets', process.execPath, [join(frontendDir, 'node_modules/vite/bin/vite.js'), 'build'], frontendDir);
run('Capacitor sync', process.execPath, [join(frontendDir, 'node_modules/@capacitor/cli/bin/capacitor'), 'sync', 'android'], frontendDir);

try {
  const syncSummary = verifyAndroidAssetsSync(
    join(frontendDir, 'dist'),
    join(androidDir, 'app', 'src', 'main', 'assets', 'public'),
  );
  console.log(
    `[Android APK] Sync gate OK: entry=${syncSummary.entry} artworks=${syncSummary.artworksCount} wasm=${syncSummary.wasmCount} maps=0`,
  );
} catch (error) {
  console.error(`[Android APK] Sync gate failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const gradle = process.env.READVERSE_GRADLE_EXECUTABLE || join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const task = variant === 'release' ? 'assembleRelease' : 'assembleDebug';
if (process.platform === 'win32') {
  run(task, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& $env:READVERSE_RESOLVED_GRADLE ${task} --no-daemon`], androidDir, {
    ...buildEnv,
    READVERSE_RESOLVED_GRADLE: gradle,
  });
} else {
  run(task, gradle, [task, '--no-daemon'], androidDir);
}

const apk = join(androidDir, 'app', 'build', 'outputs', 'apk', variant, `app-${variant}.apk`);
if (!existsSync(apk) || statSync(apk).size === 0) {
  console.error(`[Android APK] Expected APK was not produced: ${apk}`);
  process.exit(1);
}
console.log(`[Android APK] Ready: ${apk}`);
