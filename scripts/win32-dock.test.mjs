import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { normalizeDockSettings, DEFAULT_DOCK_SETTINGS } from '../server/defaults.mjs';
import { createDockManager } from '../electron/modules/dock.cjs';

function fixture(t, initial = {}, seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-dock-'));
  const shelf = path.join(dir,'shelf.json');
  if (seed) fs.writeFileSync(shelf,seed);
  const calls = { snapshots:0, polls:0, cursor:0, updates:[], sent:[], drags:[] };
  let config=normalizeDockSettings({hideInFullscreen:false,...initial});
  const service = {
    getSettings:()=>({ dock:config }), normalizeDockSettings, DEFAULT_DOCK_SETTINGS,
    getDockSnapshot:async()=>{ calls.snapshots++; return {}; },
    updateSettings:async patch=>{
      await turn();
      calls.updates.push(patch.dock);
      config=normalizeDockSettings(patch.dock,config);
      manager.applySettings({dock:config});
      return {dock:config};
    },
    getUploadsDir:()=>dir, getClip:async id=>({storedName:id, kind:'image'}),
  };
  const display={ workArea:{x:0,y:0,width:1200,height:840} };
  const screen=Object.assign(new EventEmitter(), {
    getPrimaryDisplay:()=>display, getDisplayNearestPoint:()=>display,
    getCursorScreenPoint(){calls.cursor++;return {x:500,y:400};},
  });
  const windows=[];
  class Window extends EventEmitter {
    visible=false;
    webContents=Object.assign(new EventEmitter(), {
      send:(channel,val)=>calls.sent.push([channel,val]),
      startDrag:payload=>calls.drags.push(payload),
    });
    constructor(){super();windows.push(this);}
    setAlwaysOnTop(){} setBounds(b){this.bounds=b;}
    getBounds(){return this.bounds;}
    loadFile(){return Promise.resolve();}
    isVisible(){return this.visible;}
    isDestroyed(){return !!this.dead;}
    showInactive(){this.visible=true;}
    hide(){this.visible=false;}
    destroy(){this.dead=true;this.hide();this.emit('closed');}
  }
  const ipc={};
  const bind=(name,fn)=>{ipc[name]=fn;};
  const app={ getPath:()=>dir,getFileIcon:async()=>({isEmpty:()=>false}) };
  const nativeImage={ createEmpty:()=>({}), createThumbnailFromPath:async()=>({isEmpty:()=>false}) };
  const wm={isFullscreenAppActive(){calls.polls++;return !!wm.full;}};
  const manager=createDockManager({
    app, BrowserWindow:Window, ipcMain:{on:bind,handle:bind},nativeImage,nativeTheme:new EventEmitter(),
    screen,electronDir:'.',dataDir:dir,getServerHandle:()=>service,windowManager:wm,isQuitting:()=>false,
  });
  manager.registerIpc();manager.start();
  const event={sender:windows[0]?.webContents};
  t.after(async()=>{
    await manager.drain?.();
    manager.destroy();
    if (path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('lazybox-dock-'))
      fs.rmSync(dir,{force:true,recursive:true});
  });
  const call=(name,...args)=>ipc['dock:'+name](event,...args);
  function file(name){const p=path.join(dir,name);fs.writeFileSync(p,name);return p;}
  return {dir,shelf,windows,calls,manager,wm,ipc,app,service,event,call,file};
}

test('rapid tray clicks serialize against worker acknowledgements without losing an edge',async t=>{
  const {calls,manager}=fixture(t);
  await Promise.all(Array.from({length:10},()=>manager.toggleEnabled()));
  await turn();
  assert.deepEqual(calls.updates.map(x=>x.enabled),Array.from({length:10},(_,i)=>!!(i%2)));
  assert.equal(manager.isEnabled(),true);
});

test('disabled and pinned dock do not wake; unrelated patches preserve fullscreen suppression',async t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const {call,calls,windows,wm,manager}=fixture(t);
  call('expand');call('set-pinned',true);
  t.mock.timers.tick(3600000);
  assert.equal(calls.polls,0);assert.equal(calls.cursor,0);
  wm.full=true;
  manager.applySettings({dock:{hideInFullscreen:true}});
  t.mock.timers.tick(1500);
  assert.ok(!windows[0].visible);
  manager.applySettings({dock:{widgets:{shelf:false}}});
  assert.ok(!windows[0].visible);
  manager.applySettings({dock:{enabled:false}});
  const polls=calls.polls;
  t.mock.timers.tick(3600000);
  assert.equal(calls.polls,polls);
});

test('shelf retains offline items, counts actual additions and persists FIFO changes',async t=>{
  const absent={id:'first',path:path.join(os.tmpdir(),'missing-lazybox-dock-file')};
  const {call,file,shelf}=fixture(t,{},JSON.stringify([absent]));
  const f=file('a'),g=file('b');
  const [drop]=await Promise.all([
    call('drop-files',{target:'shelf',paths:[f,f,g]}),
    ...Array.from({length:20},()=>call('shelf-add',[f,g])),
  ]);
  assert.equal(drop.count,2);
  assert.equal((await call('get-state')).shelfItems.length,3);
  await Promise.all([call('shelf-clear'),call('shelf-add',[g])]);
  assert.deepEqual(JSON.parse(fs.readFileSync(shelf)).map(x=>x.path),[g]);
});

test('unreadable shelf is never overwritten and mutations reject unwritable snapshots',async t=>{
  const {call,shelf,file}=fixture(t,{},'not json');
  const res=await call('shelf-add',[file('one')]);
  assert.equal(res.ok,false);
  assert.equal(fs.readFileSync(shelf,'utf8'),'not json');
});

test('a missing or denied file cannot discard later deliveries, shutdown drains accepted actions',async t=>{
  const {service,call,file,manager}=fixture(t);
  const files=[file('a'),file('b'),file('c')], saved=[];
  service.saveLocalFileClip=async p=>{
    await turn();
    if (p===files[1]) throw Error('locked');
    saved.push(p);
    return {};
  };
  const op=call('drop-files',{target:'clipboard',paths:files});
  await manager.drain?.();
  const result=await op;
  assert.equal(result.count,2);
  assert.deepEqual(saved,[files[0],files[2]]);
});

test('same-second ZIP requests cannot overwrite each other',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1700000000000});
  const {call,file}=fixture(t);
  await call('shelf-add',[file('one')]);
  const zips=await Promise.all([call('shelf-zip'),call('shelf-zip')]);
  assert.ok(zips.every(z=>z.ok&&z.fileCount===1));
  assert.notEqual(zips[0].zipPath,zips[1].zipPath);
});

test('foreign sender and stale drag callbacks cannot access the shelf',async t=>{
  const {manager,call,app,ipc,calls,file}=fixture(t);
  await call('shelf-add',[file('one')]);
  const stranger=await ipc['dock:get-state']({sender:{}});
  assert.ok(!stranger?.shelfItems);
  const {promise,resolve}=Promise.withResolvers();
  app.getFileIcon=()=>promise;
  const pending=call('shelf-drag-all');
  await turn();
  manager.destroy();
  resolve({isEmpty:()=>false});
  await pending;
  assert.equal(calls.drags.length,0);
});

test('async clip thumbnails and drag-out do not require a synchronous file probe',async t=>{
  const {call,file,calls}=fixture(t);
  const name='image.png';
  file(name);
  const sync=t.mock.method(fs,'existsSync',()=>{throw Error('sync I/O');});
  try {
    await call('start-clip-drag',name);
    assert.equal(calls.drags.length,1);
    assert.equal(sync.mock.callCount(),0);
  } finally { sync.mock.restore(); }
});

test('a pending state snapshot cannot update a hidden or stopped dock',async t=>{
  const {service,windows,calls,manager}=fixture(t);
  const {promise,resolve}=Promise.withResolvers();
  service.getDockSnapshot=()=>promise;
  windows[0].webContents.emit('did-finish-load');
  for(let i=0;i<100;i++) manager.refresh();
  manager.stop();
  resolve({});
  await turn();
  assert.ok(!calls.sent.some(([channel])=>channel==='dock:state'));
});

test('a failed atomic replacement preserves both the old snapshot and memory, then retries cleanly',async t=>{
  const {call,file,shelf,dir}=fixture(t);
  const first=file('saved'), second=file('later');
  await call('shelf-add',[first]);
  const before=fs.readFileSync(shelf,'utf8');
  const failure=t.mock.method(fs.promises,'rename',async()=>{throw Error('sharing violation');});
  try {
    assert.equal((await call('shelf-add',[second])).ok,false);
    assert.equal(fs.readFileSync(shelf,'utf8'),before);
    assert.deepEqual((await call('get-state')).shelfItems.map(item=>item.path),[first]);
    assert.ok(!fs.readdirSync(dir).some(name=>name.endsWith('.tmp')));
  } finally {failure.mock.restore();}
  const retried=await call('shelf-add',[second]);
  assert.equal(retried.total,2);
});

test('a delayed click-through acknowledgement cannot overwrite a different foreground target',async t=>{
  const {call,wm}=fixture(t);
  const ack=Promise.withResolvers();
  let hwnd='1';
  wm.getForegroundWindowInfo=()=>({hwnd,controlId:hwnd+':11:22:mock',title:'app'});
  wm.toggleClickThrough=()=>ack.promise;
  const first=call('window-click-through');
  hwnd='2';
  const next=(await call('get-state')).activeWindow;
  wm.getForegroundWindowInfo=()=>null;
  ack.resolve({ok:true,clickThrough:true});
  await first;
  assert.deepEqual((await call('get-state')).activeWindow,next);
});
