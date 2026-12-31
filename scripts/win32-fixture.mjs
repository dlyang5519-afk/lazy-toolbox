import { EventEmitter } from 'node:events';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const fromRoot = root => root ? createRequire(path.resolve(root, 'package.json')) : createRequire(new URL('../package.json', import.meta.url));
const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
display.workArea = display.bounds;

export const TOP = 8, PASS = 32, LAYER = 0x80000;
export function fixture(n = 1, latency = 0, root) {
  const source = fromRoot(root);
  const { createWindowManager } = source('./electron/modules/windows.cjs');
  let windows = Array.from({length:n}, (_, i) => ({
    hwnd: BigInt(i+1), pid: process.pid+300+i, tid: 90+i, cls: 'Mock', title: '文档 '+i,
    style: 0, flags: 0, alpha: 255, key: 0, props: new Map(), iconic:false
  }));
  const get = h => windows[Number(h)-1];
  const calls = { displays:0, paths:0, icons:0, writes:0, starts:0 };
  const screen = {
    getPrimaryDisplay: () => display, getAllDisplays: () => { calls.displays++; return [display]; }
  };
  const app = { async getFileIcon() {
    calls.icons++;
    if (latency) await delay(latency);
    return {isEmpty:()=>false, toDataURL:()=>'icon'};
  }};
  const api = {
    koffi: { as:BigInt, address:BigInt, register:f=>f, unregister(){}, pointer(){} },
    EnumWindows(cb) { for (const w of windows) if (!cb(w.hwnd)) break; return true; },
    GetForegroundWindow:()=>1n,
    GetWindow:()=>0n,
    GetWindowRect(h, a) { a.set([100,100,600,500]); return true; },
    GetWindowTextLengthW:h=>get(h).title.length,
    GetWindowTextW:(h,b)=>b.write(get(h).title,'utf16le')/2,
    GetClassNameW:(h,b)=>b.write(get(h).cls,'utf16le')/2,
    IsWindowVisible:()=>true, IsWindow:h=>!!get(h), IsIconic:h=>get(h).iconic,
    IsHungAppWindow:()=>false,
    GetWindowLongW:h=>get(h).style, GetWindowInfo(h,a){a[10]=get(h).style;return true;},
    GetWindowThreadProcessId(h,pid) {pid[0]=get(h).pid; return get(h).tid;},
    OpenProcess(a,b,pid){ calls.paths++; return pid; },
    CloseHandle(){},
    QueryFullProcessImageNameW(pid,f,b,size){size[0]=b.write('mock'+pid+'.exe','utf16le')/2;return true;},
    SetWindowLongW(h,i,s) { calls.writes++; const w=get(h), prev=w.style; w.style=s; if(!(s&LAYER)) w.flags=0; return prev; },
    GetLayeredWindowAttributes(h,key,alpha,flags){
      const w=get(h); key[0]=w.key;alpha[0]=w.alpha;flags[0]=w.flags;return !!w.flags;
    },
    SetLayeredWindowAttributes(h,key,alpha,flags){ calls.writes++; Object.assign(get(h),{key,alpha,flags}); return true; },
    SetWindowPos(h,z) { calls.writes++; if(z===-1) get(h).style |= TOP; if(z===-2) get(h).style &= ~TOP; return true; },
    SetPropW(h,p,v){get(h).props.set(p,v);return true;},
    GetPropW:(h,p)=>get(h).props.get(p)||0,
    RemovePropW(h,p){const value=get(h).props.get(p);get(h).props.delete(p);return value;},
    ShowWindowAsync(h,cmd){calls.writes++;get(h).iconic=cmd===6;return true;},
    ShowWindow(){calls.writes++;return true;},
    SetForegroundWindow(){calls.writes++;return true;},
    BringWindowToTop:()=>true, SetLastError(){}, GetLastError:()=>0,
  };
  const opts = { app, screen, win32:api, startGuard:async () => {calls.starts++; return { stop(){} };} };
  function recreate() {
    const manager = createWindowManager(opts);
    if (manager.supported) return manager;
    // v1.2.0 lacks dependency injection. Bind its deferred imports to the same
    // synthetic API before exposing the manager, then restore the module cache.
    const k = source.resolve('koffi'), previous = require.cache[k];
    require.cache[k] = {exports: {...api.koffi, proto(){},load:()=>({func:s=>(...args)=>api[s.match(/stdcall (\w+)\(/)[1]](...args)})}};
    try { manager.getForegroundWindowInfo(); }
    finally {
      if (previous) require.cache[k] = previous;
      else delete require.cache[k];
    }
    return manager;
  }
  return {windows, w:windows[0], api, calls, opts, manager:recreate(), recreate};
}

export function dimmerFixture(root) {
  const { createDimmerManager } = fromRoot(root)('./electron/modules/dimmer.cjs');
  const overlays = [];
  const screen = new EventEmitter();
  screen.getAllDisplays = () => [display];
  class Overlay extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {executeJavaScript:async ()=> {}});
    constructor(){super();overlays.push(this);}
    setIgnoreMouseEvents(){} setAlwaysOnTop(){} showInactive(){this.shown=true;}
    loadFile(){return Promise.resolve();}
    destroy(){this.dead=true;this.emit('closed');}
    isDestroyed(){return !!this.dead;}
  }
  const manager = createDimmerManager({BrowserWindow:Overlay,screen,electronDir:'.'});
  return {screen,overlays,manager,Overlay};
}
