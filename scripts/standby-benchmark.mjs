// Time a real 31 s idle window, including the 25 s SSE heartbeat.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname,'..'));
const source = name => pathToFileURL(path.join(root,name));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-idle-'));
process.env.LAZYBOX_DATA_DIR = dir;
const original = global.setInterval;
const counters = { heartbeat:0, scheduler:0 };
const clients=[];
let server;
try {
  const { startServer }=await import(source('server/index.mjs'));
  const { getDefaultDb }=await import(source('server/defaults.mjs'));
  fs.writeFileSync(path.join(dir,'db.json'),JSON.stringify({...getDefaultDb(),reminders:[]}));
  global.setInterval=(fn,ms,...args)=>original(()=>{
    if(ms===25000) counters.heartbeat++;
    if(ms===15000) counters.scheduler++;
    fn(...args);
  },ms);
  server=await startServer({isolated:true,port:0,dataDir:dir,onNativeNotify(){}});
  for(let i=0;i<16;i++) {
    const response=await fetch('http://127.0.0.1:'+server.port+'/api/events');
    const reader=response.body.getReader();
    clients.push(reader);
    const first=await reader.read();
    if(!new TextDecoder().decode(first.value).includes('connected')) throw Error('connection failed');
  }
  const heartbeat=Promise.all(clients.map(async reader=>{
    const next=await reader.read();
    if(!new TextDecoder().decode(next.value).includes('keepalive')) throw Error('missed heartbeat');
  }));
  global.gc?.();
  const before=process.memoryUsage.rss(), cpu=process.cpuUsage(), start=performance.now();
  await wait(31000);
  const delta=process.cpuUsage(cpu);
  console.log({ peers:clients.length,elapsedMs:Math.round(performance.now()-start), cpuMs:(delta.system+delta.user)/1000,
    rssStartMiB:+(before/1048576).toFixed(2),rssEndMiB:+(process.memoryUsage.rss()/1048576).toFixed(2),...counters });
  await Promise.race([heartbeat,wait(1000,0,{ref:false}).then(()=>{throw Error('heartbeat timeout');})]);
  console.log('keepalive frames received by all peers');
} finally {
  global.setInterval=original;
  await Promise.allSettled(clients.map(reader=>reader.cancel()));
  await server?.stop();
  if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('lazybox-idle-'))
    fs.rmSync(dir,{recursive:true,force:true});
}
