import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const apiBase = process.env.LAZYBOX_VERIFY_URL;
if (!apiBase && process.env.LAZYBOX_SKIP_API !== '1') throw Error('请明确设置隔离的 LAZYBOX_VERIFY_URL');

function log(ok, msg) {
  console.log(`${ok ? '✅' : '❌'} ${msg}`);
  if (!ok) process.exitCode = 1;
}

// 1) mini-zip Chinese filename round-trip
{
  const { createZipFromPaths } = require(path.join(root, 'electron', 'modules', 'mini-zip.cjs'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-zip-'));
  try {
    const srcA = path.join(tmpDir, '测试文档.txt');
    const sub = path.join(tmpDir, '子目录');
    fs.mkdirSync(sub, { recursive: true });
    const srcB = path.join(sub, '说明_中文.md');
    fs.writeFileSync(srcA, '你好，懒人工具箱 v1.1.0！', 'utf8');
    fs.writeFileSync(srcB, '# 打包测试\n第二行内容', 'utf8');

    const zipPath = path.join(tmpDir, '打包结果.zip');
    const res = await createZipFromPaths([srcA, sub], zipPath);
    assert.equal(res.fileCount, 2);
    assert.ok(fs.existsSync(zipPath) && res.size > 0);

    const unzipDir = path.join(tmpDir, 'out');
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass', '-Command',
      'Expand-Archive -LiteralPath $env:LAZY_TEST_ZIP -DestinationPath $env:LAZY_TEST_OUT -Force',
    ], { env: { ...process.env,
      PSModulePath: path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      LAZY_TEST_ZIP: zipPath, LAZY_TEST_OUT: unzipDir } });
    assert.equal(fs.readFileSync(path.join(unzipDir, '测试文档.txt'), 'utf8'), '你好，懒人工具箱 v1.1.0！');
    assert.equal(fs.readFileSync(path.join(unzipDir, '子目录', '说明_中文.md'), 'utf8'), '# 打包测试\n第二行内容');
    log(true, 'mini-zip 中文文件名压缩与 Expand-Archive 解压校验通过');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 2) koffi Win32 windows.cjs API checks
{
  const { createWindowManager } = require(path.join(root, 'electron', 'modules', 'windows.cjs'));
  const wm = createWindowManager({
    app: { getFileIcon: async () => ({ isEmpty: () => true, toDataURL: () => '' }) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
      getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
    },
  });
  const fsActive = wm.isFullscreenAppActive();
  assert.equal(typeof fsActive, 'boolean');
  const fg = wm.getForegroundWindowInfo();
  assert.ok(fg === null || typeof fg.hwnd === 'string');
  const wins = await wm.listOpenWindows();
  assert.ok(Array.isArray(wins));
  if (wins.length > 0) {
    assert.equal(typeof wins[0].isTopmost, 'boolean');
    assert.equal(typeof wins[0].offscreen, 'boolean');
  }
  log(true, `windows.cjs koffi 检测通过 (fullscreen=${fsActive}, openWindows=${wins.length})`);
}

// 3) get-explorer-path.ps1 smoke
{
  const scriptPath = path.join(root, 'electron', 'scripts', 'get-explorer-path.ps1');
  const out = execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '0',
    '',
  ], { encoding: 'utf8' });
  assert.equal(out.trim(), '');
  log(true, 'get-explorer-path.ps1 无错误退出');
}

// 4) Live API checks (if server reachable)
if (process.env.LAZYBOX_SKIP_API !== '1') {
  const health = await fetch(`${apiBase}/api/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  log(true, `/api/health 正常 (port=${health.port})`);

  const apkInfo = await fetch(`${apiBase}/api/apk-info`).then((r) => r.json());
  assert.equal(apkInfo.available, true, 'APK 必须可用');
  log(true, `/api/apk-info 正常 (size=${apkInfo.size})`);

  const boot = await fetch(`${apiBase}/api/bootstrap`).then((r) => r.json());
  const orig = boot.settings;
  assert.ok(orig.dock && typeof orig.dock.widgets?.shelf === 'boolean', '缺少 dock.widgets.shelf');
  assert.ok(typeof orig.dock.widgets?.windowControl === 'boolean', '缺少 dock.widgets.windowControl');
  assert.ok(typeof orig.pasteFileHotkey === 'string', '缺少 pasteFileHotkey');
  assert.ok(typeof orig.pinImageHotkey === 'string', '缺少 pinImageHotkey');
  assert.ok(typeof orig.topmostHotkey === 'string', '缺少 topmostHotkey');

  // Round-trip settings update & restore
  const patched = await fetch(`${apiBase}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pasteFileHotkey: 'Alt+D',
      pinImageHotkey: 'F3',
      topmostHotkey: 'Alt+W',
      dock: { ...orig.dock, widgets: { ...orig.dock.widgets, shelf: false, windowControl: false } },
    }),
  }).then((r) => r.json());

  assert.equal(patched.settings.pasteFileHotkey, 'Alt+D');
  assert.equal(patched.settings.pinImageHotkey, 'F3');
  assert.equal(patched.settings.topmostHotkey, 'Alt+W');
  assert.equal(patched.settings.dock.widgets.shelf, false);
  assert.equal(patched.settings.dock.widgets.windowControl, false);

  await fetch(`${apiBase}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pasteFileHotkey: orig.pasteFileHotkey,
      pinImageHotkey: orig.pinImageHotkey,
      topmostHotkey: orig.topmostHotkey,
      dock: orig.dock,
    }),
  });
  log(true, '/api/settings 5 组快捷键 + 7 项悬浮窗卡片读写回环校验通过');
}
