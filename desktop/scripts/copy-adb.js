// Copies adb.exe (+ DLLs) from the local Android SDK into vendor/adb so it gets bundled.
const fs = require('fs');
const path = require('path');

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk');
const src = path.join(sdk, 'platform-tools');
const dst = path.join(__dirname, '..', 'vendor', 'adb');
const files = ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'libwinpthread-1.dll', 'NOTICE.txt'];

fs.mkdirSync(dst, { recursive: true });
let n = 0;
for (const f of files) {
  const from = path.join(src, f);
  const to = path.join(dst, f);
  if (!fs.existsSync(from)) continue;
  // Skip identical files (adb.exe may be running as the adb server and be locked).
  if (fs.existsSync(to) && fs.statSync(to).size === fs.statSync(from).size) continue;
  fs.copyFileSync(from, to);
  n++;
}
if (!fs.existsSync(path.join(dst, 'adb.exe'))) {
  console.error(`adb.exe tidak ditemukan di ${src}. Install Android SDK Platform-Tools.`);
  process.exit(1);
}
console.log(`adb: ${n} file disalin ke ${dst}`);
