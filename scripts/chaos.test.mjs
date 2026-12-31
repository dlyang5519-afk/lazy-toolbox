import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { isolatedServer } from './isolated-server.mjs';
import { startServer } from '../server/index.mjs';
import { initStore, mutateDb, readDb, writeJsonAtomic } from '../server/store.mjs';
import { createEventStream } from '../server/events.mjs';
import { getLanAddresses } from '../server/network.mjs';

test('3000 unique actions, triplicated out of order, invalid batch tails and repeated cold reloads', () =>
  isolatedServer(async ({dir,base}) => {
    const dateKey='2031-06-01';
    const rows = Array.from({length:3000}, (_,i) => ({opId:'a'+i, ts:1000+i, kind:'water', delta:1, dateKey}));
    let seed=0x137d;
    const all = [...rows,...rows,...rows];
    for (let i=all.length-1; i>0; i--) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const j=seed%(i+1);
      [all[i],all[j]]=[all[j],all[i]];
    }
    const post = actions => fetch(base+'/api/sync/offline',{method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({actions})});
    const expected = new Set();
    for (let i=0;i<all.length;i+=1500) {
      const pending = [];
      for(let j=i;j<i+1500;j+=100) {
        const batch=all.slice(j,j+100);
        batch.forEach(x=>expected.add(x.opId));
        pending.push(post(batch).then(async r=>assert.deepEqual((await r.json()).acknowledged,batch.map(x=>x.opId))));
      }
      const bad=await post([{...rows[0],opId:'bad'+i},{...rows[0],opId:'invalid',delta:101}]);
      assert.equal(bad.status,400);
      await bad.text();
      await Promise.all(pending);
      initStore(dir);
      assert.equal(readDb().waterLogs[dateKey],expected.size);
      assert.equal(Object.keys(readDb().appliedActions).length,expected.size);
    }
  }));

test('delayed multipart finalization after TCP disconnect cannot commit to a new service', t =>
  isolatedServer(async ({dir,base,handle}) => {
    const opened=Promise.withResolvers(), release=Promise.withResolvers(), finished=Promise.withResolvers();
    const create=fs.createWriteStream;
    t.mock.method(fs,'createWriteStream',(...args)=>{
      const stream=create(...args);
      const final=stream._final?.bind(stream);
      stream._final=cb=>{
        opened.resolve();
        release.promise.then(()=>final ? final(cb) : cb());
      };
      stream.on('close',finished.resolve);
      return stream;
    });
    const body=new FormData();
    body.append('file',new Blob(['received']),'old.txt');
    const abort=new AbortController();
    const pending=fetch(base+'/api/clips/upload',{method:'POST',body,signal:abort.signal}).catch(()=>{});
    await opened.promise;
    abort.abort();
    await pending;
    let done=false;
    const stop=handle.stop().then(()=>{done=true;});
    await new Promise(resolve=>setTimeout(resolve,50));
    const early=done;
    const next=path.join(dir,'next');
    if (done) initStore(next);
    release.resolve();
    await finished.promise;
    await stop;
    await turn();
    assert.equal(early,false);
    initStore(dir);
    const clip=readDb().clips[0];
    assert.equal(clip.fileName,'old.txt');
    assert.equal(fs.readFileSync(path.join(dir,'uploads',clip.storedName),'utf8'),'received');
    initStore(next);
    assert.equal(readDb().clips.length,0);
  }));

test('malformed legacy attachment cannot invalidate a later successful commit', () =>
  isolatedServer(async ({dir,handle}) => {
    mutateDb(db=>{db.clips=Array.from({length:300},(_,id)=>({id,storedName:id===299 ? 42 : null}));});
    const saved=await handle.ingestDesktopImage(Buffer.from('png'));
    initStore(dir);
    assert.equal(readDb().clips[0].id,saved.id);
    assert.equal(fs.readFileSync(path.join(dir,'uploads',saved.storedName),'utf8'),'png');
    const file=path.join(dir,'partial.json');
    const partial={clips:[{text:'x'.repeat(8193)}]};
    writeJsonAtomic(file,partial);
    assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(partial));
  }));

test('unreadable startup DB fails before the listening socket or timers become live',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lazybox-startup-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  fs.mkdirSync(path.join(dir,'db.json'));
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const listen=t.mock.method(http.Server.prototype,'listen',()=>{throw Error('opened');});
  await assert.rejects(startServer({isolated:true,port:0,dataDir:dir}));
  assert.equal(listen.mock.callCount(),0);
});

test('adapter enumeration failure during a handover is temporary, never fatal',t=>{
  t.mock.method(os,'networkInterfaces',()=>{throw Error('adapter replaced');});
  assert.deepEqual(getLanAddresses(3838),[]);
});

test('multi-megabyte SSE replay yields to drain, stays ordered with live arrivals and rechecks deletes',t=>{
  const db = new Map();
  const events=createEventStream(id=>db.get(id));
  t.after(events.close);
  function connect(id) {
    const res=Object.assign(new EventEmitter(),{frames:[],set(){},end(){},destroy(){this.destroyed=true;},
      write(s){this.frames.push(s);this.writableLength=s.length;this.writableNeedDrain=s.length>65536;return !this.writableNeedDrain;}});
    events.connect({headers:{'last-event-id':id}},res);
    return res;
  }
  const first=connect();
  first.emit('close');
  const add=(id,text='x')=>{
    const clip={id,text,source:'pc-auto'};
    db.set(id,clip);
    events.broadcast('clip:created',{clip});
  };
  add('one','x'.repeat(1200000));
  add('two');
  add('three');
  const peer=connect(first.frames[0].split('\n')[0].slice(4));
  assert.ok(!peer.destroyed);
  assert.equal(peer.frames.length,2);
  db.delete('two');
  add('four');
  peer.writableNeedDrain=false;
  peer.writableLength=0;
  peer.emit('drain');
  assert.deepEqual(peer.frames.slice(1).map(f=>JSON.parse(f.split('data: ')[1]).clip.id),['one','three','four']);
  assert.equal(peer.listenerCount('drain'),0);
  add('huge','x'.repeat(7<<20));
  add('next');
  assert.ok(peer.frames.every(f=>f.length<(6<<20)));
  assert.match(peer.frames.at(-1),/"next"/);
});

test('short desktop image writes finish exactly, zero progress rolls back only owned partials',t=>
  isolatedServer(async ({dir,handle})=>{
    const open=fs.promises.open;
    const image=Buffer.alloc(65537,123);
    let progress=8192, calls=0;
    t.mock.method(fs.promises,'open',async (...args)=>{
      const file=await open(...args);
      const write=file.write.bind(file);
      file.write=async (buf,...rest)=>{
        calls++;
        if(!progress) return {bytesWritten:0};
        const offset=rest[0] || 0;
        return write(buf,offset,Math.min(buf.length-offset,progress));
      };
      return file;
    });
    const a=await handle.ingestDesktopImage(image);
    assert.ok(calls>=9);
    const uploads=path.join(dir,'uploads');
    assert.deepEqual(fs.readFileSync(path.join(uploads,a.storedName)),image);
    progress=0;
    await assert.rejects(handle.ingestDesktopImage(image));
    assert.deepEqual(fs.readdirSync(uploads),[a.storedName]);
    assert.equal(handle.getClips().length,1);
  }));

test('a stale desktop handle cannot read or write the next session after stop',()=>
  isolatedServer(async({dir,handle})=>{
    const oldWrite=handle.saveTextClip;
    await handle.stop();
    const next=await startServer({isolated:true,port:0,dataDir:path.join(dir,'next'),onNativeNotify(){}});
    try {
      const clip=next.saveTextClip('new').clip;
      assert.throws(()=>oldWrite('late'));
      assert.throws(()=>handle.getClips());
      assert.throws(()=>handle.deleteClipById(clip.id));
      assert.throws(()=>handle.updateSettings({autoExpireDays:55}));
      assert.deepEqual(next.getClips().map(c=>c.text),['new']);
    } finally {await next.stop();}
  }));

test('HTTP event cursor recovers several megabytes of missed text on a real loopback socket',()=>
  isolatedServer(async({base,handle})=>{
    const url=base+'/api/events';
    const first=await fetch(url);
    const stream=first.body.pipeThrough(new TextDecoderStream()).getReader();
    const token=(await stream.read()).value.match(/^id: (.+)$/m)[1];
    await stream.cancel();
    const ids=[];
    for(let n=0;n<4;n++) ids.push(handle.saveTextClip('x'.repeat(1500000)+n).clip.id);
    const resume=await fetch(url,{headers:{'Last-Event-ID':token},signal:AbortSignal.timeout(10000)});
    const reader=resume.body.pipeThrough(new TextDecoderStream()).getReader();
    const got=[];
    let waiting='';
    try {
      while(got.length<4) {
        const {done,value}=await reader.read();
        if(done) break;
        const frames=(waiting+value).split('\n\n');
        waiting=frames.pop();
        for (const frame of frames) {
          if(!frame.includes('event: clip:created')) continue;
          const {clip,replay}=JSON.parse(frame.split('data: ')[1]);
          assert.equal(replay,true);
          assert.equal(clip.text.length,1500001);
          got.push(clip.id);
        }
      }
    } finally {await reader.cancel();}
    assert.deepEqual(got,ids);
  }));
