import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter, once } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createConnection } from 'node:net';
import QRCode from 'qrcode';
import { isolatedServer } from './isolated-server.mjs';
import { getNetworkSnapshot } from '../server/network.mjs';
import { initStore, mutateDb, readDb } from '../server/store.mjs';
import { startScheduler } from '../server/scheduler.mjs';
import { applyAction, reminderFields } from '../server/protocol.mjs';
import { createPopupManager } from '../electron/modules/popup.cjs';

test('parallel bootstrap shares QR work, notices DHCP and retries failures', async t => {
  let ip = '192.168.0.2';
  t.mock.method(os, 'networkInterfaces', () => ({ wifi:[{address: ip, family:4}] }));
  const qr = t.mock.method(QRCode, 'toDataURL', async url => url);
  const values = await Promise.all(Array.from({length:100}, () => getNetworkSnapshot(3888)));
  assert.equal(qr.mock.callCount(), 1);
  assert.ok(values.every(v => v.qrDataUrl === v.selectedUrl));
  ip = '192.168.0.3';
  qr.mock.mockImplementationOnce(async () => { throw Error('test encoder failure'); });
  assert.equal((await getNetworkSnapshot(3888)).qrDataUrl, null);
  assert.equal((await getNetworkSnapshot(3888)).qrDataUrl, 'http://' + ip + ':3888');
});

test('a repeated auto-copy with a different opId stays deleted after restart', () =>
  isolatedServer(async ({base, dir, handle}) => {
    const send = opId => fetch(base+'/api/clips/text', {method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({source:'android-auto', text:'one', opId})}).then(r => r.json());
    const a = await send('first');
    assert.ok((await send('second')).deduplicated);
    handle.deleteClipById(a.clip.id);
    initStore(dir);
    assert.ok((await send('second')).deleted);
    assert.equal(handle.getClips().length, 0);
  }));

test('a late retry past the old 600 operation cap cannot resurrect a file or URL', () =>
  isolatedServer(async ({dir, handle}) => {
    const a = handle.saveTextClip('one', {opId:'old'}).clip;
    handle.deleteClipById(a.id);
    mutateDb(db => { for (let i=0; i<600; i++) db.appliedClipOps['new_'+i] = Date.now()+i+1; });
    handle.saveTextClip('new', {opId:'tail'});
    initStore(dir);
    assert.ok(readDb().appliedClipOps.old);
  }));

test('late offline snooze cannot override a newer drink, slot snooze or check-in undo', () => {
  const reminder = type => reminderFields({type}, null, type, 1);
  const db = {waterLogs:{}, reminders:[reminder('med'), reminder('water')]};
  const slotKey = '2028-01-02|09:00';
  const act = (kind, ts, extra) => applyAction(db, { kind, opId:'action'+ts, ts,
    reminderId:'med', slotKey, ...extra });
  act('snooze', 500);
  act('snooze', 400);
  assert.equal(db.reminders[0].snoozedUntil, 600500);
  act('checkin', 600);
  act('checkin', 800, {done:false});
  act('checkin', 700);
  assert.ok(!db.reminders[0].checkins[slotKey]);
  act('water', 1200, {dateKey:'2028-01-02', delta:1});
  act('snooze', 1100, {reminderId:'water'});
  assert.ok(!db.reminders[1].snoozedUntil);
});

test('idle scheduler sleeps, wakes on mutation and fires at the exact deadline only once', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazybox-timers-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  initStore(dir);
  mutateDb(db => { db.reminders = []; });
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now:+new Date(2028,1,29,9,0,1)});
  const calls = t.mock.method(global, 'structuredClone');
  const events = [];
  const stop = startScheduler({ broadcast() {}, onNativeNotify: (...args) => events.push(args.at(-1)) });
  t.after(stop);
  t.mock.timers.tick(3600000);
  assert.ok(calls.mock.callCount() <= 1);
  mutateDb(db => { db.reminders = [reminderFields({times:['10:01']}, null, 'drug', 1)]; });
  t.mock.timers.tick(58999);
  assert.equal(events.length, 0);
  t.mock.timers.tick(1);
  assert.equal(events.length, 1);
  t.mock.timers.tick(86400000);
  assert.equal(events.length, 2);
  stop();
  t.mock.timers.tick(86400000);
  assert.equal(events.length, 2);
});

test('SSE fanout has one heartbeat and releases it on the last close', () =>
  isolatedServer(async ({base, handle}) => {
    const active = new Set();
    const start = global.setInterval, clear = global.clearInterval;
    global.setInterval = (fn, ms) => {
      const h = start(fn, ms);
      if (ms === 25000) active.add(h);
      return h;
    };
    global.clearInterval = h => { active.delete(h); clear(h); };
    const clients = [];
    try {
      for (let i = 0; i < 16; i++) clients.push(await fetch(base+'/api/events'));
      assert.equal(active.size, 1);
    } finally {
      await Promise.all(clients.map(c => c.body.cancel()));
      for (let i=0; i<200 && active.size; ++i) await turn();
      global.setInterval = start;
      global.clearInterval = clear;
    }
    assert.equal(active.size, 0);
    assert.ok(handle.server.listening);
  }));

test('shutdown cannot wait indefinitely on a half-uploaded body', () =>
  isolatedServer(async ({handle}) => {
    const socket = createConnection(handle.port,'127.0.0.1');
    socket.on('error', () => {});
    await once(socket,'connect');
    const request = once(handle.server,'request');
    socket.write('POST /api/clips/text HTTP/1.1\r\nHost: 127.0.0.1:'+handle.port+
      '\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
    await request;
    const fallback = setTimeout(() => socket.destroy(), 3500);
    const before = performance.now();
    try { await handle.stop(); } finally { clearTimeout(fallback); socket.destroy(); }
    assert.ok(performance.now()-before < 3200);
  }));

function popup(t) {
  const handlers = new Map(), displayed = [];
  class Win extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {send: (_,p) => displayed.push(p.event)});
    isDestroyed() { return false; }
    loadFile() { queueMicrotask(() => this.webContents.emit('did-finish-load')); }
    setAlwaysOnTop() {} setBounds() {} showInactive() {} hide() {} destroy() {}
  }
  const ipcMain = { on() {}, handle: (name,fn) => handlers.set(name,fn) };
  const popup = createPopupManager({BrowserWindow:Win, electronDir:'.', appUrl:'http://127.0.0.1',
    nativeTheme:{}, ipcMain, screen:{getPrimaryDisplay:()=>({workArea:{}})}, isQuitting:()=>false});
  popup.registerIpc();
  t.after(popup.destroy);
  const click = (event, action='complete') => handlers.get('popup:action')({}, {
    action, event: displayed.find(e => e.reminderId === event.reminderId && e.firedAt === event.firedAt) || event,
  });
  return {popup, click, displayed};
}
const a = { type:'water', reminderId:'a', slotKey:'2028-01-01|10:00', firedAt:1 };
const b = { ...a, reminderId:'b', type:'med' };

test('a stale IPC from A cannot dismiss or confirm B, even on the same slot', async t => {
  const {popup:p,click,displayed} = popup(t);
  p.show(a);
  p.show(b);
  await turn();
  p.handleResolved(a);
  assert.equal(displayed.at(-1).reminderId, 'b');
  assert.equal((await click(a, 'dismiss')).ok, false);
  assert.equal((await click({...b,firedAt:0}, 'dismiss')).ok, false);
});

test('test notification preemption preserves the real dose waiting underneath', async t => {
  const {popup:p,click,displayed} = popup(t);
  p.show(b);
  await turn();
  const preview = {...a,isTest:true};
  p.show(preview);
  await click(preview,'dismiss');
  assert.equal(displayed.at(-1).reminderId, 'b');
});

test('popup lost response retries a stable operation, never advances the next alert', async t => {
  const {popup:p,click,displayed} = popup(t);
  const ids = [];
  const wait = Promise.withResolvers();
  t.mock.method(global, 'fetch', async (_,req) => {
    ids.push(JSON.parse(req.body).opId);
    if (ids.length === 1) throw Error('lost reply');
    return wait.promise;
  });
  t.mock.timers.enable({apis:['setTimeout']});
  p.show(a);
  p.show(b);
  await turn();
  assert.equal((await click(a)).ok, false);
  const pending = click(a);
  t.mock.timers.tick(46000);
  assert.equal(displayed.at(-1).reminderId, 'a');
  wait.resolve(Response.json({count:1}));
  await pending;
  assert.ok(ids[0] && ids[0] === ids[1]);
  t.mock.timers.tick(1000);
  assert.equal(displayed.at(-1).reminderId, 'b');
});

test('exclusive tmp collision leaves the other writer intact and cache unchanged', () =>
  isolatedServer(async ({dir}) => {
    const now = Date.now;
    const at = now();
    const other = path.join(dir,'db.json.'+process.pid+'.'+at+'.tmp');
    fs.writeFileSync(other, 'foreign');
    try {
      Date.now = () => at;
      const before = readDb();
      assert.throws(() => mutateDb(db=>db.waterLogs['2028-01-01']=2),{code:'EEXIST'});
      assert.equal(readDb(),before);
      assert.equal(fs.readFileSync(other,'utf8'),'foreign');
    } finally { Date.now=now; }
  }));

test('large clipboard history is not re-encoded on each water gesture, including after rollback', t =>
  isolatedServer(async ({dir,handle}) => {
    const str = '大图🖼️\\n\\"'.repeat(20000);
    const clip = handle.saveTextClip(str,{pinned:true}).clip;
    const stringify = t.mock.method(JSON, 'stringify');
    for (let i=0; i<10;i++) handle.logWaterQuick(1,'2028-01-01','large_'+i);
    assert.ok(stringify.mock.calls.filter(c => c.arguments[0]?.clips || c.arguments[0]?.text === str).length < 3);
    stringify.mock.restore();
    const rename = t.mock.method(fs, 'renameSync', () => { throw Error('disk full'); });
    assert.throws(()=>handle.togglePinClip(clip.id,false));
    rename.mock.restore();
    handle.logWaterQuick(1,'2028-01-01','after_failure');
    initStore(dir);
    assert.equal(handle.getClips()[0].text,str);
    assert.equal(handle.getClips()[0].pinned,true);
    assert.equal(readDb().waterLogs['2028-01-01'],11);
  }));

test('direct server stop waits for admitted copies and images and rejects later ones', t =>
  isolatedServer(async ({dir,handle}) => {
    const gate = Promise.withResolvers();
    const original = fs.promises.copyFile;
    const entered = Promise.withResolvers();
    t.mock.method(fs.promises,'copyFile',async (...args) => {
      entered.resolve();
      await gate.promise;
      return original(...args);
    });
    const copy = handle.saveLocalFileClip(path.join(dir,'sample.apk'));
    await entered.promise;
    let done=false;
    const stop = handle.stop().then(()=>{ done=true; });
    await turn(); await turn();
    const early = done;
    gate.resolve();
    await Promise.all([copy,stop]);
    assert.ok(!early);
    await assert.rejects(handle.ingestDesktopImage(Buffer.alloc(100)));
  }));

test('a failed housekeeping commit cannot take down the local server', t =>
  isolatedServer(async ({handle}) => {
    const item = handle.saveTextClip('old').clip;
    mutateDb(db => { db.clips[0].expiresAt=1; });
    const rename = t.mock.method(fs,'renameSync',()=>{throw Error('disk full');});
    assert.doesNotThrow(()=>handle.maintain());
    rename.mock.restore();
    assert.equal(handle.getClips()[0].id,item.id);
    await handle.maintain();
    assert.equal(handle.getClips().length,0);
  }));

test('failed second listen cannot redirect active requests into a different directory', () =>
  isolatedServer(async ({handle,dir}) => {
    const { startServer } = await import('../server/index.mjs');
    const other = path.join(dir,'other');
    await assert.rejects(startServer({port:handle.port, isolated:true, dataDir:other, onNativeNotify(){}}));
    handle.saveTextClip('first');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'db.json'))).clips[0]?.text,'first');
  }));

test('short vector write and repeated pin, delete, restart agree byte for byte with JSON projection', t =>
  isolatedServer(async ({dir,handle}) => {
    const write = fs.writevSync;
    t.mock.method(fs,'writevSync',(fd,parts)=>write(fd,[parts[0].subarray(0,12)]));
    const text = '多字节🪟"'.repeat(4096);
    for (let i=0;i<8;i++) handle.saveTextClip(text+i,{opId:'test'+i});
    const a = handle.getClips()[1].id;
    handle.togglePinClip(a,true);
    handle.deleteClipById(handle.getClips()[4].id);
    const snapshot = JSON.parse(JSON.stringify(readDb()));
    initStore(dir);
    assert.deepEqual(readDb(),snapshot);
  }));

test('replayed settings and dock pin commands preserve the DB and do not clone unrelated text', t =>
  isolatedServer(async ({handle})=>{
    const clip=handle.saveTextClip('x'.repeat(65536),{pinned:true}).clip;
    const settings=handle.getSettings();
    const rename=t.mock.method(fs,'renameSync');
    const clone=t.mock.method(global,'structuredClone');
    for(let i=0;i<3;i++){
      assert.deepEqual(handle.updateSettings(settings),settings);
      assert.equal(handle.togglePinClip(clip.id,true).pinned,true);
    }
    assert.equal(rename.mock.callCount(),0);
    assert.equal(handle.togglePinClip(clip.id,false).pinned,false);
    assert.ok(handle.deleteClipById(clip.id));
    assert.equal(clone.mock.callCount(),0);
    assert.equal(rename.mock.callCount(),2);
  }));
