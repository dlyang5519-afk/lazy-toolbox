import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DEFAULT_SETTINGS, normalizeSettings } from '../server/defaults.mjs';

const require = createRequire(import.meta.url);
const {
  sanitizeClipboardFileName,
  buildDropFilesBuffer,
  prepareNamedClipboardFile,
} = require('../electron/modules/clipboard-sync.cjs');
const { computePeekAction } = require('../electron/modules/windows.cjs');
const { clampDimmerLevel, DEFAULT_DIMMER_LEVEL } = require('../electron/modules/dimmer.cjs');
const { createHotkeyManager, HOTKEY_SPECS } = require('../electron/modules/hotkeys.cjs');

test('buildDropFilesBuffer builds valid UTF-16LE DROPFILES payload with double null terminator', () => {
  const sampleA = path.resolve('C:\\测试目录\\报告.pdf');
  const sampleB = path.resolve('D:\\demo\\notes.txt');
  const buf = buildDropFilesBuffer([sampleA, sampleB]);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.readUInt32LE(0), 20);
  assert.equal(buf.readInt32LE(4), 0);
  assert.equal(buf.readInt32LE(8), 0);
  assert.equal(buf.readUInt32LE(12), 0);
  assert.equal(buf.readUInt32LE(16), 1);

  const expectedBody = Buffer.from(`${sampleA}\0${sampleB}\0\0`, 'utf16le');
  assert.deepEqual(buf.subarray(20), expectedBody);
  assert.equal(buildDropFilesBuffer([]), null);
});

test('prepareNamedClipboardFile preserves readable Chinese names, sanitizes reserved/illegal names, and prunes old stages', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-stage-test-'));
  try {
    const uploadsDir = path.join(tmpRoot, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const srcFile = path.join(uploadsDir, 'f_abc123.pdf');
    fs.writeFileSync(srcFile, 'hello-pdf');

    assert.equal(sanitizeClipboardFileName('..\\a:b*c?"<d>|e.pdf'), 'a_b_c___d__e.pdf');
    assert.equal(sanitizeClipboardFileName('CON.txt'), 'CON_file.txt');
    assert.equal(sanitizeClipboardFileName('nul'), 'nul_file');

    const staged = await prepareNamedClipboardFile(srcFile, '季度报告?.pdf', uploadsDir);
    assert.ok(staged && fs.existsSync(staged));
    assert.equal(path.basename(staged), '季度报告_.pdf');
    assert.equal(fs.readFileSync(staged, 'utf8'), 'hello-pdf');
    assert.equal(fs.readFileSync(srcFile, 'utf8'), 'hello-pdf');

    const stageRoot = path.join(uploadsDir, '.clip-stage');
    for (let i = 0; i < 14; i++) {
      const oldDir = path.join(stageRoot, `old_${i}`);
      fs.mkdirSync(oldDir, { recursive: true });
      const oldTime = new Date(Date.now() - (i + 1) * 60_000);
      fs.utimesSync(oldDir, oldTime, oldTime);
    }
    // Make one very old dir (> 30 min)
    const expiredDir = path.join(stageRoot, 'expired');
    fs.mkdirSync(expiredDir, { recursive: true });
    const expTime = new Date(Date.now() - 45 * 60_000);
    fs.utimesSync(expiredDir, expTime, expTime);

    await prepareNamedClipboardFile(srcFile, '最新.pdf', uploadsDir);
    const remaining = fs.readdirSync(stageRoot);
    assert.ok(remaining.length <= 10, `expected <=10 staged dirs, got ${remaining.length}`);
    assert.equal(remaining.includes('expired'), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('computePeekAction handles minimize, restore with new open windows, and stale reset', () => {
  assert.equal(computePeekAction(null, () => false), 'minimize');
  const snap = {
    windows: [{ hwndStr: '101' }, { hwndStr: '102' }],
    savedMainWindow: false,
  };
  assert.equal(
    computePeekAction(snap, (w) => w.hwndStr === '102'),
    'restore'
  );
  assert.equal(
    computePeekAction(snap, () => false),
    'minimize'
  );
  assert.equal(
    computePeekAction({ windows: [], savedMainWindow: true }, (w) => Boolean(w.isMainWindow)),
    'restore'
  );
});

test('clampDimmerLevel prevents pitch-black lockout and defaults safely', () => {
  assert.equal(clampDimmerLevel(0), 10);
  assert.equal(clampDimmerLevel(-50), 10);
  assert.equal(clampDimmerLevel(99), 70);
  assert.equal(clampDimmerLevel(100), 70);
  assert.equal(clampDimmerLevel(34.6), 35);
  assert.equal(clampDimmerLevel('bad'), DEFAULT_DIMMER_LEVEL);
});

test('settings and hotkey manager include all 6 hotkeys with Alt+D desktop peek default', () => {
  assert.equal(DEFAULT_SETTINGS.desktopPeekHotkey, 'Alt+D');
  assert.equal(normalizeSettings({}).desktopPeekHotkey, 'Alt+D');
  assert.equal(normalizeSettings({ desktopPeekHotkey: 'Alt+X' }).desktopPeekHotkey, 'Alt+X');
  assert.equal(HOTKEY_SPECS.length, 6);

  const registered = new Map();
  const fakeShortcut = {
    unregisterAll: () => registered.clear(),
    register: (accel, fn) => {
      if (registered.has(accel)) return false;
      registered.set(accel, fn);
      return true;
    },
  };
  const mgr = createHotkeyManager({ globalShortcut: fakeShortcut });
  const status = mgr.registerAll(normalizeSettings({}), {
    launcher: () => {},
    clipboard: () => {},
    pasteFile: () => {},
    pinImage: () => {},
    topmost: () => {},
    desktopPeek: () => {},
  });
  assert.equal(status.desktopPeekHotkey, 'Alt+D');
  assert.equal(status.desktopPeekRegistered, true);
  assert.equal(status.launcherRegistered, true);
  assert.equal(status.clipboardRegistered, true);
  assert.equal(status.pasteFileRegistered, true);
  assert.equal(status.pinImageRegistered, true);
  assert.equal(status.topmostRegistered, true);
});
