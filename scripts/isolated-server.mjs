import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function isolatedServer(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-test-'));
  const apkPath = path.join(dir, 'sample.apk');
  const before = process.env.LAZYBOX_DATA_DIR;
  process.env.LAZYBOX_DATA_DIR = dir;
  let handle;
  try {
    // Test the serving path without opening any packaged build or joining mDNS.
    fs.writeFileSync(apkPath, 'isolated APK route fixture');
    const { startServer } = await import('../server/index.mjs');
    handle = await startServer({ isolated: true, port: 0, dataDir: dir, apkPath, onNativeNotify() {} });
    const base = 'http://127.0.0.1:' + handle.port;
    return await run({ base, dir, handle });
  } finally {
    await handle?.stop();
    if (before === undefined) delete process.env.LAZYBOX_DATA_DIR;
    else process.env.LAZYBOX_DATA_DIR = before;
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('lazybox-test-')) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await isolatedServer(async ({ base }) => {
    process.env.LAZYBOX_VERIFY_URL = base;
    console.log('Isolated source server', base, '(temporary LAZYBOX_DATA_DIR, APK fixture)');
    await import('./verify-v1.1.mjs');
  });
}
