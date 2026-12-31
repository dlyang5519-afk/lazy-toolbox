import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { startMdnsBroadcaster } from '../server/mdns.mjs';
import { createEventStream } from '../server/events.mjs';
import { createPopupManager } from '../electron/modules/popup.cjs';
import { createClipboardSync } from '../electron/modules/clipboard-sync.cjs';
import { setImmediate as turn } from 'node:timers/promises';

test('DHCP change replaces stale mDNS A/TXT, no duplicate or post-stop announcement', t => {
  t.mock.method(dgram,'createSocket',() => { throw Error('test forbids LAN access'); });
  const announced = [], destroyed = [];
  class Fake {
    server = {mdns:new EventEmitter()};
    publish({txt}) { announced.push(txt.ip); return new EventEmitter(); }
    destroy() { destroyed.push(this); }
  }
  let ip = '192.168.0.9';
  const service = startMdnsBroadcaster({port:3838, Publisher:Fake,
    addresses:()=>[ip], getSelectedIp:()=>ip, native:true});
  t.after(() => service.stop());
  assert.deepEqual(announced,[ip]);
  ip = '192.168.1.22';
  service.refresh();
  service.refresh();
  assert.deepEqual(announced,['192.168.0.9',ip]);
  assert.equal(destroyed.length,1);
  service.stop();
  ip='192.168.0.1';
  service.refresh();
  assert.equal(announced.length,2);
});

test('bounded SSE permits brief backpressure without losing dose after a large frame', t => {
  const stream = createEventStream();
  t.after(stream.close);
  const make = () => Object.assign(new EventEmitter(), {frames:[], set(){}, end(){},
    write(text){ this.frames.push(text); }, destroy(){this.destroyed=true;}});
  const slow = make(), fast = make();
  stream.connect({},slow);
  stream.connect({},fast);
  slow.writableNeedDrain = true;
  slow.writableLength = 90000;
  stream.broadcast('reminder:due',{id:'med'});
  assert.equal(slow.frames.length,2);
  slow.writableLength = 6 * 1048576;
  for (let i=0;i<1000;i++) stream.broadcast('clips:changed',{i});
  assert.ok(slow.destroyed);
  assert.equal(slow.frames.length,2);
  assert.equal(fast.frames.length,1002);
});

test('clipboard sequence change while reading cannot label old pixels as a new image', async t => {
  let seq=1, notify;
  const values=[];
  const f = createClipboardSync({getServerHandle:()=>({ingestDesktopText:v=>values.push(v)}),
    isQuitting:()=>false, getSequence:()=>seq, subscribe:fn=>{notify=fn;return ()=>{};},
    clipboard:{readText:()=>{ if (seq===2) { seq++; return 'torn'; } return 'good'; }}});
  t.after(f.stop);
  f.start(true);
  seq++;
  notify();
  await turn();
  await turn();
  assert.deepEqual(values,['good']);
});

test('a late water resolution for a prior slot cannot dismiss the newer popup', async t => {
  let action;
  class Window extends EventEmitter {
    webContents = new EventEmitter();
    loadFile() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {}
    isDestroyed(){return false;} hide(){} destroy(){}
  }
  const shown=[];
  Window.prototype.loadFile = function() {
    this.webContents.send = (_,data)=>shown.push(data.event);
    queueMicrotask(()=>this.webContents.emit('did-finish-load'));
  };
  Window.prototype.setBounds = () => {};
  const current = {type:'water', reminderId:'water',slotKey:'now',firedAt:500};
  const q = createPopupManager({BrowserWindow:Window,electronDir:'.',isQuitting:()=>false,
    nativeTheme:{},screen:{getPrimaryDisplay:()=>({workArea:{}})},ipcMain:{on(){},handle(_,fn){action=fn;}}});
  t.after(q.destroy);
  Window.prototype.showInactive = () => {};
  q.registerIpc();
  q.show(current);
  await turn();
  q.handleResolved({type:'water',at:300});
  assert.ok((await action({}, {action:'dismiss',event:shown.at(-1)})).ok);
});

test('same-session reconnect replays only new surviving clips, never stale payloads', t => {
  const db = new Map();
  const events = createEventStream(id => db.get(id));
  t.after(events.close);
  const connect = id => {
    const res = Object.assign(new EventEmitter(),{set(){},frames:[],end(){},write(s){this.frames.push(s);}});
    events.connect({headers:{'last-event-id':id}},res);
    res.emit('close');
    return res.frames;
  };
  const cursor = frame => frame.match(/^id: (.+)$/m)?.[1];
  const id = cursor(connect()[0]);
  assert.ok(id);
  for (const key of ['a','b','c']) {
    const clip = {id:key,text:'old',source:'pc-auto'};
    db.set(key,clip);
    events.broadcast('clip:created',{clip,source:clip.source});
  }
  db.delete('a');
  db.set('b',{...db.get('b'),text:'updated'});
  const frames = connect(id);
  assert.equal(frames.length,3);
  assert.match(frames[1],/"replay":true/);
  assert.match(frames[1],/"updated"/);
  assert.equal(connect(cursor(frames[1])).length,2);
  for (const other of [cursor(frames.at(-1)), 'foreign_0', 'invalid', null]) assert.equal(connect(other).length,1);
});

test('late mDNS readiness after a DHCP failure retries once and never revives a stopped instance', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const peers=[];
  class Fake {
    constructor(){
      const mdns=new EventEmitter();
      mdns.update=()=>{throw Error('adapter gone');};
      this.server={mdns};
      peers.push(mdns);
    }
    publish(){return new EventEmitter();}
    destroy(){}
  }
  const service=startMdnsBroadcaster({port:3838,native:true,Publisher:Fake,addresses:()=>['192.168.1.56']});
  t.after(service.stop);
  assert.doesNotThrow(()=>peers[0].emit('ready'));
  t.mock.timers.tick(1500);
  assert.equal(peers.length,2);
  service.stop();
  peers[1].emit('ready');
  t.mock.timers.tick(90000);
  assert.equal(peers.length,2);
});

test('fallback discovery notices a removed address even when no new interface is added', t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const ips=['192.168.1.20','10.0.0.8'];
  const published=[];
  class Fake {
    server={mdns:new EventEmitter()};
    publish({txt}){published.push(txt.ip);return new EventEmitter();}
    destroy(){}
  }
  const service=startMdnsBroadcaster({port:3838,native:false,Publisher:Fake,addresses:()=>ips});
  t.after(service.stop);
  ips.shift();
  t.mock.timers.tick(5500);
  assert.deepEqual(published,['192.168.1.20','10.0.0.8']);
  service.stop();
  ips.unshift('192.168.0.9');
  t.mock.timers.tick(10000);
  assert.equal(published.length,2);
});

test('real Bonjour library joins and releases multicast groups once per address, with no native-mode poll',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const ticks=t.mock.method(global,'setInterval');
  let ip='192.168.1.18';
  const joined=[],left=[],ttls=[];
  t.mock.method(os,'networkInterfaces',()=>({wifi:[{family:'IPv4',address:ip,internal:false}]}));
  t.mock.method(dgram,'createSocket',()=>Object.assign(new EventEmitter(),{
    bind(port,_host,cb){assert.equal(port,5353);queueMicrotask(()=>{this.emit('listening');cb();});},
    addMembership(_group,addr){joined.push(addr);},
    dropMembership(_group,addr){left.push(addr);},
    setMulticastTTL(n){ttls.push(n);}, setMulticastInterface(){},
    send(){throw Error('unexpected packet');}, close(){}
  }));
  const service=startMdnsBroadcaster({port:3838,native:true});
  t.after(service.stop);
  await turn();
  ip='192.168.2.28';
  service.refresh();
  await turn();
  service.stop();
  assert.deepEqual(joined,['192.168.1.18','192.168.2.28']);
  assert.deepEqual(left,joined);
  assert.deepEqual(ttls,[255,255]);
  assert.equal(ticks.mock.callCount(),0);
});
