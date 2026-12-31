// Node harness for the tray startup policy. Includes the local service and app
// indexer, not Chromium, the real desktop, or a real network.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { mock } from 'node:test';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname,'..'));
const source = name => pathToFileURL(path.join(root,name));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-tray-'));
const worker = fs.existsSync(source('electron/modules/desktop-server.mjs'));
process.env.LAZYBOX_DATA_DIR = dir;
const rss = () => +(process.memoryUsage.rss() / 1048576).toFixed(2);
let server;
try {
  const {createAppIndexer} = await import(source('electron/apps.cjs'));
  const start = worker ? (await import(source('electron/modules/desktop-server.mjs'))).startDesktopServer
    : (await import(source('server/index.mjs'))).startServer;
  const {getDefaultDb} = await import(source('server/defaults.mjs'));
  fs.writeFileSync(path.join(dir,'db.json'),JSON.stringify({...getDefaultDb(),reminders:[]}));
  server = await start({isolated:true,dataDir:dir,port:0,onNativeNotify(){}});
  const entries=Array.from({length:250},(_,i)=>({
    name:'应用程序_'+i+'.lnk', isFile:()=>true, isDirectory:()=>false
  }));
  const scan=d=>d===dir ? entries : [];
  mock.method(fs,'readdirSync',scan);
  mock.method(fs.promises,'readdir',async d=>scan(d));
  let icons=0;
  const index=createAppIndexer({dataDir:dir,app:{getPath:()=>dir,getFileIcon:async()=>{
    icons++;
    return null;
  }}});
  // v1.2.0 unconditionally preloads. The hidden branch is checked separately by startup.test.
  if (!worker) await index.getApps();
  await wait(500);
  global.gc?.();
  const cpu=process.cpuUsage();
  await wait(10000);
  const delta=process.cpuUsage(cpu);
  console.log('tray before first launch', {rssMiB:rss(),icons,cpuMsIn10s:(delta.user+delta.system)/1000});
  const t=performance.now();
  const apps=await index.getApps();
  const latency=performance.now()-t;
  if (apps.length !== entries.length || icons !== entries.length) throw Error('incomplete result');
  global.gc?.();
  console.log('first launch index', {ms:+latency.toFixed(3),apps:apps.length,rssMiB:rss()});
} finally {
  mock.restoreAll();
  await server?.stop();
  if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('lazybox-tray-'))
    fs.rmSync(dir,{recursive:true,force:true});
}
