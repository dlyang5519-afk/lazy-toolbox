import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, dimmerFixture, TOP, PASS, LAYER } from './win32-fixture.mjs';

function target(manager) {
  const fg = manager.getForegroundWindowInfo();
  return fg.controlId || fg.hwnd;
}
const snapshot = w => [w.style, ...(w.style & LAYER ? [w.flags,w.key,w.alpha]:[])];

test('recycled, desktop, self and malformed handles cannot become control targets', async () => {
  const {manager:m, w, calls} = fixture();
  const id = (await m.listOpenWindows())[0].hwnd;
  w.tid++;
  assert.equal(m.toggleTopmost(id).ok,false);
  assert.equal(m.rescueWindow(id).ok,false);
  assert.equal(m.focusWindow(id).ok,false);
  w.cls = 'Shell_TrayWnd';
  assert.equal(m.rescueWindow(target(m)).ok,false);
  w.pid=process.pid; w.cls='Mock';
  assert.equal(m.focusWindow(target(m)).ok,false);
  assert.equal((await m.toggleClickThrough('NaN')).ok,false);
  assert.equal(calls.writes,0);
});

test('failed writes never claim success, incomplete click-through rolls back', async () => {
  for (const fault of ['top','alpha','layer','pass','frame','guard','marker','throw']) {
    const {api,w,opts,recreate}=fixture();
    const pos=api.SetWindowPos, set=api.SetWindowLongW;
    api.SetWindowPos=(h,z)=> (fault==='top'&&z===-1 || fault==='frame'&&z===0) ? false : pos(h,z);
    api.SetWindowLongW=(h,i,s)=> {
      if (fault==='throw' && s&PASS) throw Error('stale');
      if ((fault==='layer' && s&LAYER) || (fault==='pass' && s&PASS)) return 0;
      return set(h,i,s);
    };
    if (fault==='alpha') api.SetLayeredWindowAttributes=()=>false;
    if (fault==='marker') api.SetPropW=()=>false;
    if (fault==='guard') opts.startGuard=async ()=>{throw Error('no child');};
    const m=recreate(), id=target(m);
    if (fault==='top') assert.equal(m.toggleTopmost(id).ok,false);
    assert.equal((await m.setClickThrough(id,true)).ok,false,fault);
    assert.equal(w.style,0,fault);
  }
});

test('duplicate enable is idempotent, failures preserve the recovery record for retry', async () => {
  const {manager:m,w,api} = fixture();
  const id=target(m);
  assert.equal((await m.setClickThrough(id,true)).ok,true);
  assert.equal((await m.setClickThrough(id,true)).ok,true);
  const original=api.SetWindowLongW;
  api.SetWindowLongW=()=>0;
  assert.equal(m.restoreAllClickThrough().ok,false);
  assert.equal(m.getClickThroughWindows().length,1);
  api.SetWindowLongW=original;
  assert.equal(m.restoreAllClickThrough().ok,true);
  assert.equal(w.style,0);
  assert.equal(w.props.size,0);
});

test('recover original color key, alpha and flags even after a fresh process starts', async () => {
  for (const flags of [0,1,2,3]) for (const alpha of [33,242,249,255]) for (const top of [0,TOP]) {
    const {manager:m,w,recreate}=fixture();
    w.style=(flags?LAYER:0)|top; Object.assign(w,{flags,key:0xface,alpha});
    const before=snapshot(w);
    assert.equal((await m.setClickThrough(target(m),true)).ok,true);
    assert.ok(w.style&PASS);
    w.style|=0x200;
    const restart=recreate();
    restart.recoverClickThrough(process.pid);
    before[0]|=0x200;
    assert.deepEqual(snapshot(w),before);
    assert.equal(w.props.size,0);
  }
});

test('restore never strips foreign transparency or follows a reused handle, even on same thread', async () => {
  const {manager:m,w,calls}=fixture();
  const id=target(m);
  w.style=PASS|LAYER; w.flags=2;
  assert.equal((await m.toggleClickThrough(id)).ok,false);
  assert.equal(calls.writes,0);
  w.style=0;
  assert.equal((await m.toggleClickThrough(id)).ok,true);
  w.props.clear();
  const n=calls.writes;
  m.restoreAllClickThrough();
  assert.equal(calls.writes,n);
  assert.deepEqual(m.getClickThroughWindows(),[]);
});

test('do not apply transparency without guard ACK, stale or cancelled activation is dropped', async () => {
  for (const action of ['reuse','stop','race']) {
    const {w,opts,recreate,calls}=fixture();
    const {promise, resolve}=Promise.withResolvers();
    opts.startGuard=()=>promise;
    const m=recreate(), id=target(m);
    const first=m.toggleClickThrough(id);
    assert.equal(calls.writes,0);
    if (action==='reuse') w.pid++;
    else if (action==='stop') m.restoreAllClickThrough();
    else await m.toggleClickThrough(id);
    resolve({stop(){}});
    await first;
    assert.equal(w.style,0);
  }
});

test('manual opacity survives restoration and stale ownership cannot clear third-party layering', async () => {
  const {manager:m,w}=fixture(), id=target(m);
  await m.setClickThrough(id,true);
  assert.equal(m.setWindowOpacity(id,55).ok,true);
  m.disableClickThrough(id);
  assert.deepEqual(snapshot(w),[LAYER,2,0,140]);
  w.props.clear();
  assert.equal(m.setWindowOpacity(id,100).ok,true);
  assert.equal(w.style,LAYER);
});

test('peek rejects stale PID and does not drop entries before asynchronous minimize completes', () => {
  const {manager:m,w,api,calls}=fixture();
  const show=api.ShowWindowAsync;
  api.ShowWindowAsync=()=>true;
  assert.equal(m.toggleDesktopPeek().count,1);
  assert.equal(m.getDesktopPeekState().count,1);
  api.ShowWindowAsync=show;
  w.iconic=true;
  w.pid++;
  assert.equal(m.getDesktopPeekState().active,false);
  m.toggleDesktopPeek();
  assert.equal(calls.writes,0);
  w.iconic=false;
  api.ShowWindowAsync=()=>false;
  assert.equal(m.toggleDesktopPeek().count,0);
});

test('window enumeration is bounded and concurrent requests share icon work',async () => {
  const {manager:m,windows,calls}=fixture(100,1);
  for (const w of windows) w.pid=windows[0].pid;
  const sets=await Promise.all(Array.from({length:20},()=>m.listOpenWindows()));
  assert.ok(sets.every(list=>list.length===40));
  assert.equal(calls.icons,1);
  assert.equal(calls.displays,1);
  assert.equal(calls.paths,1);
});

test('dimmer coalesces display bursts and fails open on renderer crash',async () => {
  const {manager:m,screen,overlays}=dimmerFixture();
  m.toggle();
  for(let i=0;i<100;i++)screen.emit('display-metrics-changed');
  await delay(150);
  assert.equal(overlays.length,1);
  overlays[0].webContents.emit('render-process-gone');
  assert.equal(m.getState().enabled,false);
  assert.ok(overlays[0].dead);
  assert.equal(screen.listenerCount('display-metrics-changed'),0);
});

test('a partially created dimmer cannot strand a window, stale callbacks cannot reenable',async () => {
  const {manager:m,screen,overlays,Overlay}=dimmerFixture();
  Overlay.prototype.loadFile=()=>{throw Error('failed');};
  m.toggle();
  assert.equal(m.getState().enabled,false);
  assert.ok(overlays[0].dead);
  Overlay.prototype.loadFile=async()=>{};
  m.toggle();screen.emit('display-added');m.destroy();
  overlays[1].webContents.emit('did-finish-load');
  await delay(150);
  assert.ok(overlays.every(w=>w.dead&&!w.shown));
});

test('a denied style read, unresponsive window or unknown IPC handle cannot escape the manager', async () => {
  const {manager:m,api,calls}=fixture();
  const id=target(m);
  assert.equal(m.toggleTopmost('').ok,false);
  api.GetWindowInfo=()=>false;
  assert.equal((await m.setClickThrough(id,true)).ok,false);
  assert.equal(m.setWindowOpacity(id,60).ok,false);
  api.GetWindowInfo=()=>true;
  api.IsHungAppWindow=()=>true;
  assert.equal((await m.toggleClickThrough(id)).ok,false);
  assert.equal(m.toggleTopmost(id).ok,false);
  assert.equal(m.rescueWindow(id).ok,false);
  assert.equal(calls.writes,0);
});

test('same-class same-thread reuse during guard startup and during style mutation', async () => {
  for (const phase of ['before', 'during']) {
    const {manager:m,w,api,calls}=fixture();
    const id=target(m);
    if (phase==='during') api.SetWindowLongW=()=>{w.props.clear(); w.style=LAYER;return 0;};
    const first=m.toggleClickThrough(id);
    if (phase==='before') w.props.clear();
    assert.equal((await first).ok,false);
    assert.equal(calls.writes,0);
  }
});

test('transient identity read failure preserves the recovery record and guardian',async () => {
  const {manager:m,api,w}=fixture();
  const id=target(m);
  await m.toggleClickThrough(id);
  const read=api.GetClassNameW;
  api.GetClassNameW=()=>0;
  assert.equal(m.getClickThroughWindows().length,1);
  assert.equal(m.disableClickThrough(id).ok,false);
  api.GetClassNameW=read;
  assert.equal(m.disableClickThrough(id).ok,true);
  assert.equal(w.style,0);
});

test('guard loss cancels all active windows and can start again',async () => {
  const {opts,recreate,windows}=fixture(3);
  let lost,starts=0;
  opts.startGuard=async fn=>{lost=fn;starts++;return {stop(){}};};
  const m=recreate(), ids=(await m.listOpenWindows()).map(w=>w.hwnd);
  await Promise.all(ids.map(id=>m.toggleClickThrough(id)));
  assert.ok(windows.every(w=>w.style&PASS));
  lost();
  assert.ok(windows.every(w=>!w.style&&!w.props.size));
  await m.toggleClickThrough(ids[0]);
  assert.equal(starts,2);
  m.restoreAllClickThrough();
});

test('partial opacity failure does not leave a layer, even after transient marker refusal', () => {
  const {manager:m,api,w}=fixture();
  const id=target(m);
  const mark=api.SetPropW;
  api.SetPropW=()=>false;
  assert.equal(m.setWindowOpacity(id,50).ok,false);
  api.SetPropW=mark;
  api.SetLayeredWindowAttributes=()=>false;
  assert.equal(m.setWindowOpacity(id,50).ok,false);
  assert.equal(w.style,0);
  assert.equal(w.props.size,0);
});

test('a stalled icon cannot poison future window listings', async () => {
  const {opts,recreate}=fixture();
  opts.app.getFileIcon=()=>new Promise(()=>{});
  const m=recreate();
  const signal=AbortSignal.timeout(2200);
  const result=await Promise.race([m.listOpenWindows(),delay(1600,[],{signal,ref:false})]);
  assert.equal(result.length,1);
  assert.equal(result[0].icon,'');
  opts.app.getFileIcon=async()=>({ isEmpty:()=>false,toDataURL:()=>'recovered' });
  assert.equal((await m.listOpenWindows())[0].icon,'recovered');
});

test('dimmer discards stale failures and rejected loads, retains other displays during changes', async () => {
  const {manager:m,screen,overlays,Overlay}=dimmerFixture();
  const [d]=screen.getAllDisplays();
  const {promise,reject}=Promise.withResolvers();
  Overlay.prototype.loadFile=()=>promise;
  m.toggle();m.toggle();
  Overlay.prototype.loadFile=async()=>{};
  m.toggle();
  reject(Error('stale'));
  screen.getAllDisplays=()=>[d,{...d,id:2}];
  screen.emit('display-added');
  await delay(100);
  assert.equal(m.getState().enabled,true);
  assert.equal(overlays.length,3);
  assert.equal(overlays[1].dead,undefined);
  m.destroy();
  Overlay.prototype.loadFile=async()=>{throw Error('rejected');};
  m.toggle();
  await delay(1);
  assert.equal(m.getState().enabled,false);
  assert.ok(overlays.every(w=>w.dead));
});

test('window token uses a real Koffi pointer, guard ACK and stop require no desktop access', async () => {
  const { createRequire }=await import('node:module');
  const require=createRequire(import.meta.url);
  const k=require('koffi');
  const {manager:m,api}=fixture();
  Object.assign(api.koffi,{address:k.address,as:k.as});
  const id=target(m);
  assert.equal(m.toggleTopmost(id).ok,true);
  assert.equal(m.setWindowOpacity(id,65).ok,true);
  assert.equal(m.setWindowOpacity(id,100).ok,true);
  if (process.platform==='win32') {
    const { startGuard }=require('../electron/modules/window-guard.cjs');
    const guard=await startGuard(()=>assert.fail('guard disconnected'));
    guard.stop();
  }
});

test('a monitor-sized window displaced outside the monitor must not suppress the dock',()=>{
  const {manager:m,api}=fixture();
  api.SHQueryUserNotificationState=()=>1;
  api.MonitorFromWindow=()=>1n;
  api.GetMonitorInfoW=(_,mi)=>{mi.set([40,0,0,1920,1080]);return true;};
  api.GetWindowRect=(_,r)=>{r.set([-1800,0,120,1080]);return true;};
  assert.equal(m.isFullscreenAppActive(),false);
  api.GetWindowRect=(_,r)=>{r.set([0,0,1920,1080]);return true;};
  assert.equal(m.isFullscreenAppActive(),true);
});

test('closing the last click-through target releases the idle helper without a user gesture',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {opts,recreate,api}=fixture();
  let stopped=0;
  opts.startGuard=async()=>({stop(){stopped++;}});
  const manager=recreate();
  await manager.toggleClickThrough(target(manager));
  api.IsWindow=()=>false;
  t.mock.timers.tick(125000);
  await Promise.resolve();
  assert.equal(stopped,1);
});

test('recover after injected failures at each restore write across 256 native alpha values',async()=>{
  const {manager:m,w,api}=fixture();
  const id=target(m);
  for (let alpha=0;alpha<256;alpha++) {
    Object.assign(w,{style:LAYER, key:0x620100|alpha, flags:alpha%2?1:3, alpha});
    const expected=snapshot(w);
    assert.equal((await m.toggleClickThrough(id)).ok,true);
    const method=['SetWindowLongW','SetWindowPos','SetLayeredWindowAttributes'][alpha%3];
    const write=api[method];
    api[method]=()=>0;
    m.disableClickThrough(id);
    api[method]=write;
    assert.equal(m.restoreAllClickThrough().ok,true);
    assert.equal(w.props.size,0);
    assert.deepEqual(snapshot(w),expected);
  }
});

test('guard retries incomplete enumeration and unreadable target identities or layered alpha',async()=>{
  for(const fault of ['enum','throw','identity','attrs']){
    const {api,manager:m,w,recreate}=fixture();
    Object.assign(w,{style:LAYER,flags:3,alpha:248,key:0xbada55});
    const initial=snapshot(w);
    await m.setClickThrough(target(m),true);
    const restore=recreate();
    const before={...api};
    if(fault==='enum') api.EnumWindows=()=>0;
    if(fault==='throw') api.EnumWindows=()=>{throw Error('temporarily unavailable');};
    if(fault==='identity') api.GetClassNameW=()=>0;
    if(fault==='attrs') api.GetLayeredWindowAttributes=()=>false;
    assert.equal(restore.recoverClickThrough(process.pid).ok,false,fault);
    Object.assign(api,before);
    assert.equal(restore.recoverClickThrough(process.pid).ok,true);
    assert.deepEqual(snapshot(w),initial);
    assert.equal(w.props.size,0);
    m.restoreAllClickThrough();
  }
});
