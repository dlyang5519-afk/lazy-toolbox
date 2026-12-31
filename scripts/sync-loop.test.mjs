import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { build } from 'esbuild';

// Exercise the actual hook and client, replacing only React's mount/runtime,
// the EventSource socket and the remote HTTP peer.
async function mount(t, revision=0) {
  const { outputFiles } = await build({
    stdin:{contents:"export {useToolboxSync} from './src/hooks/useToolboxSync'; export {api} from './src/api';",resolveDir:process.cwd()},
    bundle:true, write:false, platform:'node', format:'esm',
    define:{'import.meta.env':'{}'},
    plugins:[{ name:'mount', setup(b){
      b.onResolve({filter:/^react$/},()=>({path:'react',namespace:'mount'}));
      b.onLoad({filter:/.*/,namespace:'mount'},()=>({contents:`
        export const useCallback=f=>f, useRef=current=>({current}), useEffect=f=>globalThis.effects.push(f),
        useState=x=>[typeof x==='function'?x():x,()=>{}];`}));
    }}]
  });
  const {useToolboxSync,api} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text+'\n//# sourceURL=sync-loop-fixture.mjs').toString('base64'));
  let es, clips, settings, software, reads=0, boots=0;
  const memory = new Map();
  const localStorage = {setItem:(k,v)=>memory.set(k,v),getItem:k=>memory.get(k),removeItem:k=>memory.delete(k)};
  localStorage.setItem('lazybox.reminder.journal.v2',JSON.stringify({reminders:[],waterLogs:{},revision,pending:[],nativeIds:[]}));
  class Stream extends EventTarget {
    static OPEN=1; static CLOSED=2;
    constructor(url) {super();this.url=new URL(url,location.href).href;this.readyState=1;es=this;}
    close(){this.readyState=2;}
  }
  const cleanups=[];
  t.after(()=>cleanups.forEach(clean=>clean?.()));
  for(const [key,value] of Object.entries({localStorage,window:new EventTarget(),document:new EventTarget(),effects:[],
    EventSource:Stream,location:{href:'http://localhost:3838'}})) {
    const prev = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>prev ? Object.defineProperty(globalThis,key,prev) : delete globalThis[key]);
  }
  window.location = location;
  const data = {revision:2,reminders:[],waterLogs:{},settings:{},network:{},clips:[],software:[],eventVersion:'v1'};
  api.bootstrap = async()=>{boots++;return structuredClone(data);};
  api.getReminders = async()=>{ if(++reads>10) throw Error('runaway refresh'); return structuredClone(data); };
  api.apkInfo = async()=>({});
  const fn=()=>{};
  const service=useToolboxSync({remindersRef:{current:[]},waterLogsRef:{current:{}},settingsRef:{current:{}},
    setReminders:fn,setWaterLogs:fn,setClips:v=>{clips=v;},setSoftware:v=>{software=v;},setSettings:v=>{settings=v;},setNetwork:fn,
    setApkInfo:fn,setAlerts:fn,triggerDueAlert:fn,pushToast:fn,setPcOrigin:fn});
  cleanups.push(...effects.map(f=>f()));
  await turn();
  return {api, es, service, data, get software(){return software;},get settings(){return settings;}, get reads(){return reads;},get boots(){return boots;},get clips(){return clips;}};
}

test('restored PC with lower revision does not drive an infinite HTTP loop', async t => {
  const hook = await mount(t, 100);
  assert.ok(hook.reads <= 1, 'unexpected reads: '+hook.reads);
});

test('1000 SSE invalidations during a slow pull collapse into one fresh follow-up', async t => {
  const hook = await mount(t);
  let calls=0;
  const first = Promise.withResolvers();
  hook.api.getClips=async()=>++calls===1 ? first.promise : {clips:[{id:'fresh'}]};
  for(let i=0;i<1000;i++) hook.es.dispatchEvent(new Event('clips:changed'));
  await turn();
  first.resolve({clips:[{id:'old'}]});
  await turn();
  assert.equal(calls,2);
  assert.deepEqual(hook.clips,[{id:'fresh'}]);
});

test('bootstrap-to-subscribe version gap triggers a full pull just once', async t => {
  const hook = await mount(t);
  hook.es.onopen();
  hook.es.dispatchEvent(new MessageEvent('connected',{data:JSON.stringify({version:'v2'})}));
  await turn();
  assert.equal(hook.boots,2);
});

test('a delayed bootstrap never rolls back newer settings, software or clips delivered on the same stream',async t=>{
  const hook=await mount(t);
  const delayed=Promise.withResolvers();
  hook.api.bootstrap=()=>delayed.promise;
  hook.api.getClips=async()=>({clips:[{id:'new'}]});
  const sync=hook.service.syncWithServer();
  await turn();
  const emit=(type,data)=>hook.es.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)}));
  emit('settings:changed',{settings:{autoSyncClipboard:false}});
  emit('software:updated',{software:[{id:'new'}]});
  emit('clips:changed',{});
  await turn();
  delayed.resolve(structuredClone(hook.data));
  await sync;
  assert.deepEqual(hook.settings,{autoSyncClipboard:false});
  assert.deepEqual(hook.software,[{id:'new'}]);
  assert.deepEqual(hook.clips,[{id:'new'}]);
});

async function queue(t,items,failDelete=false){
  const {outputFiles}=await build({entryPoints:['src/lib/offlineClipQueue.ts'],write:false,format:'esm'});
  const q=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
  const original=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  t.after(()=>original?Object.defineProperty(globalThis,'indexedDB',original):delete globalThis.indexedDB);
  const db={close(){},transaction(){
    const tx={objectStore:()=>({
      getAll:()=>complete(items.slice()),
      delete(id){queueMicrotask(()=>{
        if(failDelete) tx.onerror();
        else {items.splice(items.findIndex(x=>x.id===id),1);tx.oncomplete();}
      });}
    })};
    return tx;
  }};
  function complete(result) {
    const req={result};
    queueMicrotask(()=>req.onsuccess());
    return req;
  }
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:()=>complete(db)}});
  return q;
}

test('a changed target cannot acknowledge a pending offline share',async t=>{
  const items=[{kind:'text',id:'one',text:'keep'}];
  const q=await queue(t,items);
  let switched=false;
  const result=await q.flushOfflineQueue({sendText:async()=>{switched=true;}},()=>switched);
  assert.equal(result.flushed,0);
  assert.equal(items.length,1);
});

test('failed IndexedDB deletion is never reported as flushed',async t=>{
  const items=[{kind:'text',id:'one',text:'keep'}];
  const q=await queue(t,items,true);
  const result=await q.flushOfflineQueue({sendText:async()=>{}});
  assert.deepEqual(result,{flushed:0,failed:true});
  assert.equal(items.length,1);
});

test('damaged blob metadata is retained without blocking valid later shares',async t=>{
  const items=[{kind:'file',id:'bad',createdAt:1,fileName:'lost'},{kind:'text',id:'good',createdAt:2,text:'sent'}];
  const q=await queue(t,items);
  const result=await q.flushOfflineQueue({sendText:async()=>{}});
  assert.deepEqual(result,{flushed:1,failed:true});
  assert.deepEqual(items.map(x=>x.id),['bad']);
});
