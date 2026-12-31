import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const entry = new URL('../electron/main.cjs', import.meta.url);
const main = require.resolve('../electron/main.cjs');
let run;

// The real entry imports this test module in place of Electron and every
// project dependency, including the worker. Only the lifecycle is exercised.
export let app;
export const nativeTheme = {}, powerMonitor = new EventEmitter();
export const ipcMain = { on() {}, handle(channel) { run.ipc.add(channel); } };
export const dialog = { showErrorBox() { run.failed = true; } };
export class BrowserWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
  constructor() { super(); run.windows.push(this); }
  removeMenu() {}
  loadURL(url) { run.loads.push({ url, registered:run.ipc.has('desktop:get-auto-launch') }); }
  isDestroyed() { return false; }
  isMinimized() { return false; }
  show() {}
  focus() { run.focuses++; }
}
export function startDesktopServer() {
  run.started.resolve();
  return run.server.promise;
}
export function watchAddresses() {}
export const createAutoStartManager = () => ({ isAutoStartLaunch:run.auto });
export const createWindowManager = () => ({ recoverClickThrough(){}, restoreAllClickThrough(){} });
export const createHotkeyManager = () => ({ registerAll(){} });
export const createTrayManager = () => ({ create:()=>run.ready.resolve() });
export function createPopupManager(options) {
  run.popup = options;
  return { registerIpc(){}, destroy(){} };
}
export function createDockManager() {
  return { registerIpc(){}, start(){}, destroy(){}, drain(){} };
}
export const createLauncherManager = createDockManager;
export const createPinImageManager = () => ({ registerIpc(){}, destroyAll(){} });
export const createDimmerManager = () => ({ destroy(){} });
export const createClipboardSync = () => ({ start(){}, stop(){}, refresh(){} });
export const createAppIndexer = () => ({ warmUp(){run.preloaded=true;} });
export const createRecentFilesManager = () => ({});
export const createPasteToFileManager = () => ({});

async function boot(t, auto = false) {
  run = {
    auto, windows:[], loads:[], focuses:0, ipc:new Set(),
    started:Promise.withResolvers(), server:Promise.withResolvers(), ready:Promise.withResolvers(),
    drain:Promise.withResolvers(), stopped:Promise.withResolvers(),
  };
  app = Object.assign(new EventEmitter(), {
    commandLine:{appendSwitch(){}}, requestSingleInstanceLock:()=>true, setAppUserModelId(){},
    whenReady:()=>Promise.resolve(),
    quit() {
      let prevented = false;
      app.emit('before-quit',{preventDefault(){ prevented = true; }});
      if (!prevented) run.stopped.resolve();
    },
  });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry.href && !specifier.startsWith('node:')) {
        return { url: import.meta.url, shortCircuit:true };
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete require.cache[main];
    powerMonitor.removeAllListeners();
  });
  t.mock.timers.enable({apis:['setTimeout']});
  require(main);
  await run.started.promise;
}

async function listen() {
  run.server.resolve({getSettings:()=>({}), stop:()=>run.drain.promise, wake:async()=>{run.wakes++;}});
  await run.ready.promise;
}

test('startup waits for service ownership and IPC, repeated launches share one window',async t=>{
  await boot(t);
  app.emit('second-instance');
  app.emit('second-instance');
  run.popup.showMainWindow();
  assert.equal(run.loads.length,0);
  await listen();
  assert.equal(run.windows.length,1);
  assert.equal(run.loads[0].registered,true);
  app.emit('second-instance');
  assert.equal(run.windows.length,1);
  assert.equal(run.focuses,1);
});

test('failed listen must not load another local service with the app preload',async t=>{
  await boot(t);
  t.mock.method(console,'error',()=>{});
  app.emit('second-instance');
  run.server.reject(Error('EADDRINUSE'));
  await run.stopped.promise;
  assert.equal(run.failed,true);
  assert.equal(run.loads.length,0);
});

test('a pending explicit launch overrides tray-only startup exactly once',async t=>{
  await boot(t,true);
  app.emit('second-instance');
  await listen();
  assert.equal(run.windows.length,1);
  assert.equal(run.loads[0].registered,true);
});

test('tray startup stays hidden and a second launch cannot reopen it during shutdown',async t=>{
  await boot(t,true);
  await listen();
  assert.equal(run.windows.length,0);
  app.quit();
  app.emit('second-instance');
  app.quit();
  await turn();
  run.drain.resolve();
  await run.stopped.promise;
  assert.equal(run.windows.length,0);
});

test('a slow ready-to-show callback cannot resurface a window during service shutdown', async t=>{
  await boot(t);
  await listen();
  app.quit();
  run.windows[0].emit('ready-to-show');
  run.drain.resolve();
  await run.stopped.promise;
  assert.equal(run.focuses,0);
});

test('hidden autostart skips eager Pinyin and shell icon work until requested',async t=>{
  await boot(t,true);
  await listen();
  t.mock.timers.tick(10000);
  assert.ok(!run.preloaded);
});

test('wall clock change and resume reschedule deadlines without a poll per window',async t=>{
  await boot(t);
  await listen();
  run.wakes=0;
  const changed=[];
  for (let i=0;i<3;i++) app.emit('browser-window-created',{},{
    hookWindowMessage(id,fn){if(id===0x001e) changed.push(fn);}
  });
  assert.ok(changed.length);
  changed.forEach(f=>f());
  t.mock.timers.tick(500);
  await turn();
  assert.equal(run.wakes,1);
  powerMonitor.emit('resume');
  t.mock.timers.tick(500);
  await turn();
  assert.equal(run.wakes,2);
  app.quit();
  changed.forEach(f=>f());
  t.mock.timers.tick(500);
  run.drain.resolve();
  await run.stopped.promise;
  assert.equal(run.wakes,2);
});
