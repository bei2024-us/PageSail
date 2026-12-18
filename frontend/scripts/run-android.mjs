import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] === 'usb' ? 'usb' : 'emulator';
const sdkRoots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk')].filter(Boolean);
const adb = sdkRoots.map((root) => join(root, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')).find(existsSync) || 'adb';
const devicesResult = spawnSync(adb, ['devices'], { encoding: 'utf8' });
if (devicesResult.status !== 0) {
  console.error(devicesResult.stderr || 'adb devices failed; check Android SDK and PATH.');
  process.exit(1);
}
const devices = devicesResult.stdout.split(/\r?\n/).slice(1).map((line) => line.trim().split(/\s+/)).filter((parts) => parts[1] === 'device').map((parts) => parts[0]);
const matching = devices.filter((serial) => mode === 'usb' ? !serial.startsWith('emulator-') : serial.startsWith('emulator-'));
const serial = process.env.ANDROID_SERIAL || matching[0];
if (!serial || !devices.includes(serial)) {
  console.error(`No connected ${mode} device found. Available: ${devices.join(', ') || 'none'}`);
  process.exit(1);
}
const capacitorCli = fileURLToPath(new URL('../node_modules/@capacitor/cli/bin/capacitor', import.meta.url));
const result = spawnSync(process.execPath, [capacitorCli, 'run', 'android', `--target=${serial}`], { stdio: 'inherit', env: process.env });
process.exit(result.status ?? 1);
