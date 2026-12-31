import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname,'..'));
const source = name => pathToFileURL(path.join(root,name));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-service-'));
const worker = fs.existsSync(source('electron/modules/desktop-server.mjs'));
process.env.LAZYBOX_DATA_DIR = dir;
const rss = () => +(process.memoryUsage.rss() / 1048576).toFixed(2);
let server;
try {
  const { getDefaultDb } = await import(source('server/defaults.mjs'));
  const start = worker ? (await import(source('electron/modules/desktop-server.mjs'))).startDesktopServer
    : (await import(source('server/index.mjs'))).startServer;
  const db = getDefaultDb();
  db.reminders = [];
  // Open the same minimal database, then seed a 7.5 MiB history in a second run.
  const open = () => {
    fs.writeFileSync(path.join(dir,'db.json'),JSON.stringify(db));
    return start({isolated:true, dataDir:dir, port:0, onNativeNotify(){}});
  };
  server = await open();
  await wait(300);
  global.gc?.();
  const cpu = process.cpuUsage();
  await wait(5000);
  const diff = process.cpuUsage(cpu);
  console.log(worker?'worker':'direct','RSS MiB',rss(),'CPU ms in 5s',(diff.user+diff.system)/1000);
  await server.stop();
  db.clips = Array.from({length:240},(_,id)=>({id:String(id),kind:'text',text:'x'.repeat(32768),pinned:true}));
  server = await open();
  db.clips = [];
  console.log('service hot path, medians/p95 over 20 calls, 7.5 MiB history');
  async function measure(name, fn) {
    await fn(-1);
    global.gc?.();
    const latency=[], block=[];
    for (let i=0;i<20;i++) {
      const start = performance.now();
      const result = fn(i);
      block.push(performance.now()-start);
      await result;
      latency.push(performance.now()-start);
      await wait(1);
    }
    function numbers(a) { a.sort((a,b)=>a-b);return [a[10],a[18]].map(n=>n.toFixed(3)).join('/'); }
    console.log(name,'sync slice ms',numbers(block),'end-to-end ms',numbers(latency));
  }
  await measure('water',i=>server.logWaterQuick(1,'2028-01-01','op_'+i.toString().replace('-','x')));
  await measure('12 MiB image',()=>server.ingestDesktopImage(Buffer.allocUnsafeSlow(12*1048576).fill(22)));
  const persisted = JSON.parse(fs.readFileSync(path.join(dir,'db.json'),'utf8'));
  console.log('persisted water/images',persisted.waterLogs['2028-01-01'],persisted.clips.filter(c=>c.kind==='image').length);
} finally {
  await server?.stop();
  if (path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('lazybox-service-'))
    fs.rmSync(dir,{recursive:true,force:true});
}
