import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createClipboardSync } from '../electron/modules/clipboard-sync.cjs';
import { createLauncherManager } from '../electron/modules/launcher.cjs';
import { createRecentFilesManager } from '../electron/modules/recent-files.cjs';
import { createPasteToFileManager } from '../electron/modules/paste-to-file.cjs';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-desktop-'));
  t.after(() => fs.rmSync(dir,{recursive:true, force:true}));
  return dir;
}

test('one scan per burst, no blocking stat, ranking refreshed after cache expiry', async t => {
  const dir = temp(t);
  for (let i=0; i<20; i++) fs.writeFileSync(path.join(dir,i+'.txt'),'ok');
  const app = { getPath: key => key==='desktop' ? dir : '', getFileIcon: () => null };
  const previous = process.env.APPDATA;
  process.env.APPDATA = '';
  t.after(() => { process.env.APPDATA = previous; });
  const stat = t.mock.method(fs,'statSync');
  const scan = t.mock.method(fs.promises,'readdir');
  const mgr = createRecentFilesManager({app,shell:{}});
  const results = await Promise.all(Array.from({length:20}, (_,i) => mgr.getRecentFiles(i+1)));
  assert.equal(stat.mock.calls.filter(c => c.arguments[0].startsWith(dir)).length, 0);
  assert.equal(scan.mock.callCount(), 1);
  results.forEach((list,i) => assert.equal(list.length,i+1));
  fs.writeFileSync(path.join(dir,'last.txt'),'last');
  t.mock.method(Date,'now',()=>Date.parse('2099-01-01'));
  assert.equal((await mgr.getRecentFiles())[0].name,'last.txt');
});

test('launcher retains data delivered before ready and drops previous generation replies', async t => {
  let win;
  const seen = {};
  class Window extends EventEmitter {
    constructor() { super(); win = this; }
    webContents = Object.assign(new EventEmitter(), {send: (_,p) => Object.assign(seen,p)});
    isDestroyed() { return false; }
    setAlwaysOnTop() {} loadFile() {} setBounds() {} show() {} focus() {}
  }
  const stale = Promise.withResolvers();
  let n = 0;
  const launcher = createLauncherManager({ BrowserWindow: Window, isQuitting:()=>false, electronDir:'.',
    getServerHandle:()=>null, nativeTheme:{}, screen:{getCursorScreenPoint(){},getDisplayNearestPoint:()=>({workArea:{}})},
    windowManager:{listOpenWindows:async()=>['a']},
    recentFilesManager:{getRecentFiles:async()=> ++n===1 ? stale.promise : ['current']} });
  launcher.open();
  await turn();
  win.webContents.emit('did-finish-load');
  assert.deepEqual(seen.windows,['a']);
  launcher.open();
  await turn();
  stale.resolve(['stale']);
  await turn();
  assert.deepEqual(seen.recentFiles,['current']);
});

test('paste captures the gesture immediately and never overwrites a racing writer', async t => {
  const dir = temp(t);
  let text = 'original';
  const paste = createPasteToFileManager({electronDir:'.',app:{getPath:()=>dir},
    clipboard:{readImage:()=>null,readText:()=>text}});
  const first = paste.pasteNow({target:'desktop'});
  text = 'later';
  const saved = await Promise.all([first,...Array.from({length:24},()=>paste.pasteNow({target:'desktop'}))]);
  assert.equal(new Set(saved.map(s=>s.path)).size,25);
  assert.equal(fs.readFileSync(saved[0].path,'utf8'),'original');
  for (const entry of saved.slice(1)) assert.equal(fs.readFileSync(entry.path,'utf8'),'later');
});

function clipboardFixture(t) {
  const writes = [];
  let seq = 1, text = '', callback, locked = false;
  const png = Buffer.from([137,80,78,71,13,10,26,10,1]);
  const clipboard = {
    readBuffer:()=>locked ? null : png, availableFormats:()=>['image/png'], readText:()=>text,
    writeText: v=>{ text=v; ++seq; }, writeImage:()=>{text=''; ++seq;},
    readImage:()=>({isEmpty:()=>locked,toPNG:()=>png})
  };
  const handle = { ingestDesktopImage: data=>writes.push(data), ingestDesktopText: value=>writes.push(value) };
  const sync = createClipboardSync({clipboard, isQuitting:()=>false, getServerHandle:()=>handle, getSequence:()=>seq,
    subscribe(fn) { callback=fn; return ()=>{ callback=null; }; }});
  t.after(sync.stop);
  return {sync, writes, handle, clipboard, get listener(){return callback;},
    change(value='', lock=false) { ++seq; text=value; locked=lock; callback?.(); },
    unlock(){ locked=false; }, png };
}

test('notifications suppress echo, persist a genuinely new copy and release on disable', async t => {
  const f = clipboardFixture(t);
  f.sync.start(false);
  assert.ok(!f.listener);
  f.sync.setEnabled(true);
  assert.ok(f.listener);
  f.sync.writeText('remote');
  f.listener();
  await turn();
  assert.equal(f.writes.length,0);
  f.change('a');
  await turn();
  f.change('b');
  await turn();
  f.change('a');
  await turn();
  assert.deepEqual(f.writes,['a','b','a']);
  f.sync.setEnabled(false);
  assert.ok(!f.listener);
});

test('delayed PNG rendering retries a locked owner, same sequence enters once', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const f = clipboardFixture(t);
  f.sync.start(true);
  f.change('',true);
  await turn();
  f.unlock();
  t.mock.timers.tick(500);
  await turn();
  f.listener?.();
  await turn();
  assert.deepEqual(f.writes,[f.png]);
});

test('a failed clipboard commit is not silently acknowledged; no reentrant duplicate', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const f = clipboardFixture(t);
  let attempts = 0;
  f.handle.ingestDesktopText = async v => {
    if (!attempts++) throw Error('busy');
    f.writes.push(v);
  };
  f.sync.start(true);
  f.change('retry');
  await turn();
  t.mock.timers.tick(700);
  await turn();
  assert.deepEqual(f.writes,['retry']);
});

test('isolated desktop service serializes concurrent mutations off the main loop and shuts down cleanly', async t => {
  const { startDesktopServer } = await import('../electron/modules/desktop-server.mjs');
  const dataDir = temp(t);
  const file = path.join(dataDir,'test.bin');
  fs.writeFileSync(file,'drop');
  let settings, taken = false;
  const server = await startDesktopServer({dataDir,port:0,isolated:true,
    takeDrop(ticket){ if (!taken && ticket==='key') {taken=true;return file;} },
    onSettingsChanged(s) {settings=s;}});
  t.after(() => server.stop());
  const base = 'http://127.0.0.1:'+server.port;
  const drop = () => fetch(base+'/api/desktop/drop',{headers:{'X-Drop-Ticket':'key'}});
  assert.equal(await (await drop()).text(),'drop');
  assert.equal((await drop()).status,404);
  await server.updateSettings({autoExpireDays:17});
  assert.equal(settings.autoExpireDays,17);
  assert.equal(server.getSettings().autoExpireDays,17);
  const today = '2028-01-01';
  const ops = Array.from({length:100},(_,i)=>server.logWaterQuick(1,today,'op_'+(i%30)));
  const image = server.ingestDesktopImage(Buffer.alloc(1048576,7));
  const text = server.ingestDesktopText('sample');
  const stop = server.stop();
  const [,,clip] = await Promise.all([Promise.all(ops),image,text,stop]);
  assert.equal(clip.clip.text,'sample');
  const db = JSON.parse(fs.readFileSync(path.join(dataDir,'db.json'),'utf8'));
  assert.equal(db.waterLogs[today],30);
  assert.equal(db.clips.length,2);
  assert.equal(fs.statSync(path.join(dataDir,'uploads',db.clips.find(c=>c.storedName).storedName)).size,1048576);
  await assert.rejects(server.logWaterQuick());
});

test('application index handles extension case, inaccessible icons, usage during scan and rapid launches', async t => {
  const {createAppIndexer} = await import('../electron/apps.cjs');
  const dir = temp(t);
  const one=path.join(dir,'Example.LNK');
  fs.writeFileSync(one,'');
  const original = fs.promises.readdir;
  t.mock.method(fs.promises,'readdir',(d,...args)=>d===dir ? original(d,...args) : Promise.resolve([]));
  t.mock.method(fs,'readdirSync',()=>[{name:'Example.LNK',isFile:()=>true,isDirectory:()=>false}]);
  const gate=Promise.withResolvers();
  const started=Promise.withResolvers();
  const apps=createAppIndexer({dataDir:dir,app:{getPath:()=>dir,
    getFileIcon:async()=>{ started.resolve(); await gate.promise; throw Error('denied'); }},
    shell:{openPath:async()=>''}});
  const scan=apps.getApps(true);
  await started.promise;
  await Promise.all(Array.from({length:20},()=>apps.launchApp(one)));
  gate.resolve();
  const list=await scan;
  assert.equal(list[0].usage,20);
  assert.equal(list[0].name,'Example');
  assert.equal(list[0].icon,'');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'launcher-usage.json')))[one],20);
});

test('native clipboard subscription binds tray-only owner once and releases callbacks and fallback', async t => {
  const {subscribeClipboard} = await import('../electron/modules/clipboard-sync.cjs');
  const app = new EventEmitter();
  let owner, changes = 0;
  const events = [];
  class Base extends EventEmitter {
    constructor(opts) { super(); assert.equal(opts.show,false); owner=this; }
    getNativeWindowHandle() { return Buffer.from([1,0,0,0]); }
    isDestroyed() {return !!this.done;}
    hookWindowMessage(id,fn) {this.on(String(id),fn);}
    unhookWindowMessage(id) {this.removeAllListeners(String(id));}
    destroy(){this.done=true;this.emit('closed');}
  }
  const api={AddListener:h=>events.push(['on',h]),RemoveListener:h=>events.push(['off',h])};
  const off=subscribeClipboard(app,{getAllWindows:()=>[]},()=>changes++,Base,api);
  if (off) t.after(off);
  assert.ok(owner);
  assert.equal(off.owner(),owner);
  owner.emit(String(0x031d));
  assert.equal(changes,1);
  off();
  off();
  assert.ok(owner.isDestroyed());
  assert.equal(app.listenerCount('browser-window-created'),0);
  assert.deepEqual(events,[['on',1n],['off',1n]]);
});

test('new sequence always gets its own retry budget after a permanently locked image',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f = clipboardFixture(t);
  f.sync.start(true);
  f.change('',true);
  await turn();
  for(let i=0;i<7;i++){t.mock.timers.tick(4000);await turn();}
  f.change('',true);
  await turn();
  f.unlock();
  t.mock.timers.tick(100);
  await turn();
  assert.deepEqual(f.writes,[f.png]);
});

test('an old staging job finishing late cannot prune the current Explorer paste',async t=>{
  const {prepareNamedClipboardFile}=await import('../electron/modules/clipboard-sync.cjs');
  const dir=temp(t);
  const src=path.join(dir,'original.bin');
  fs.writeFileSync(src,'ok');
  const entered=Promise.withResolvers(), gate=Promise.withResolvers();
  const link=fs.promises.link;
  t.mock.method(fs.promises,'link',async(from,to)=>{
    if (to.endsWith('old.bin')) {entered.resolve();await gate.promise;}
    return link(from,to);
  });
  const old=prepareNamedClipboardFile(src,'old.bin',dir);
  await entered.promise;
  const file=await prepareNamedClipboardFile(src,'latest.bin',dir);
  const past=new Date(0);
  fs.utimesSync(path.dirname(file),past,past);
  gate.resolve();
  await old;
  assert.equal(fs.readFileSync(file,'utf8'),'ok');
});

test('clipboard PNG format throws or has a torn signature, valid native pixels still transfer',async t=>{
  const f=clipboardFixture(t);
  f.sync.start(true);
  f.clipboard.readBuffer=()=>{throw Error('unsupported');};
  f.change();
  await turn();
  f.clipboard.readBuffer=()=>Buffer.from([137,80,78,71,0,0,0,0]);
  f.change();
  await turn();
  assert.deepEqual(f.writes,[f.png,f.png]);
});

test('native file copy checks the sequence again after opening, frees only untransferred memory',async ()=>{
  const {writeFilePathsToClipboard:write}=await import('../electron/modules/clipboard-sync.cjs');
  for (const failure of ['lock','move','open','changed','empty','set','success']) {
    let freed=0, closed=0, cleared=0, opened=false;
    const api={GlobalAlloc:()=>1,GlobalLock:()=>failure!=='lock',GlobalUnlock(){},GlobalFree(){freed++;},
      RtlMoveMemory(){if(failure==='move') throw Error('copy');},
      OpenClipboard(){ if(failure==='open')throw Error('access');return opened=true; },
      CloseClipboard(){closed++;},EmptyClipboard(){cleared++;return failure!=='empty';},
      SetClipboardData(){return failure!=='set';}};
    const ok=await write(['tmp'],1n,()=>!(opened && failure==='changed'),api);
    assert.equal(ok,failure==='success',failure);
    assert.equal(freed,ok ? 0 : 1,failure);
    assert.equal(closed,Number(opened));
    if(failure==='changed') assert.equal(cleared,0);
  }
});

test('launcher drag uses asynchronous thumbnails and ignores stale or foreign gestures',async t=>{
  const dir=temp(t), file=path.join(dir,'x.png');
  fs.writeFileSync(file,'ok');
  let win, thumbnails=0;
  const handlers={}, drags=[];
  class Window extends EventEmitter {
    constructor(){super();win=this;}
    webContents=Object.assign(new EventEmitter(),{startDrag:v=>drags.push(v),send(){}});
    isDestroyed(){return false;}
    setAlwaysOnTop(){} loadFile(){} setBounds(){} show(){} focus(){}
  }
  const delayed=Promise.withResolvers(), waiting=Promise.withResolvers();
  const bind=(name,fn)=>handlers[name]=fn;
  const icon={isEmpty:()=>false};
  const launcher=createLauncherManager({BrowserWindow:Window,electronDir:'.',ipcMain:{on:bind,handle:bind},
    app:{getFileIcon:()=>{waiting.resolve();return delayed.promise;}},isQuitting:()=>false,
    nativeImage:{createFromPath:()=>({isEmpty:()=>false,resize:()=>icon}),createThumbnailFromPath:async()=>{thumbnails++;return icon;}},
    getServerHandle:()=>({getDesktopClips:async()=>[], getClip:async()=>({kind:'image',storedName:'x.png'}),getUploadsDir:()=>dir}),
    nativeTheme:{},screen:{getCursorScreenPoint(){},getDisplayNearestPoint:()=>({workArea:{}})},
    windowManager:{listOpenWindows:async()=>[]},recentFilesManager:{getRecentFiles:async()=>[]}});
  launcher.registerIpc();
  launcher.open();
  const probe=t.mock.method(fs,'existsSync');
  const current={sender:win.webContents};
  const first=handlers['launcher:start-file-drag'](current,file);
  await waiting.promise;
  await handlers['launcher:start-clip-drag'](current,'clip');
  await handlers['launcher:start-clip-drag']({sender:{startDrag:v=>drags.push(v)}},'clip');
  delayed.resolve(icon);
  await first;
  assert.equal(probe.mock.callCount(),0);
  assert.equal(thumbnails,1);
  assert.deepEqual(drags,[{file,icon}]);
});

test('pinning native pixels encodes only once and shutdown cancels stale history reads',async t=>{
  const {createPinImageManager}=await import('../electron/modules/pin-image.cjs');
  const dir=temp(t);
  fs.writeFileSync(path.join(dir,'pic.png'),'pixels');
  let created=0, encoded=0, decoded=0;
  const image={isEmpty:()=>false,toPNG:()=>{encoded++;return Buffer.from('pixels');},getSize:()=>({width:200,height:200})};
  const gate=Promise.withResolvers();
  class Window extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{id:++created});
    loadFile(){} setAlwaysOnTop(){} isDestroyed(){return false;} destroy(){}
  }
  const pins=createPinImageManager({BrowserWindow:Window,electronDir:'.',ipcMain:{on(){},handle(){}},
    clipboard:{readImage:()=>image},nativeImage:{createFromBuffer:()=>{decoded++;return image;}},
    screen:{getCursorScreenPoint:()=>({x:100,y:100}),getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1200,height:800}})},
    getServerHandle:()=>({getClip:()=>gate.promise,getUploadsDir:()=>dir})});
  const probe=t.mock.method(fs,'existsSync');
  assert.ok((await pins.pinFromClipboardOrClip()).ok);
  const pending=pins.pinFromClipboardOrClip('old');
  pins.destroyAll();
  gate.resolve({kind:'image',storedName:'pic.png'});
  await pending;
  assert.equal(created,1);
  assert.equal(encoded,1);
  assert.equal(decoded,0);
  assert.equal(probe.mock.callCount(),0);
});
