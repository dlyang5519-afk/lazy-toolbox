// Synthetic shell latency, real JS work. No access to desktop windows.
import { fixture, dimmerFixture } from './win32-fixture.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const {manager, calls, windows} = fixture(40, 3, process.argv[2]);
const measure = async () => {
  const start = performance.now();
  await manager.listOpenWindows();
  return +(performance.now()-start).toFixed(3);
};
const cold = await measure();
for (const w of windows) w.pid=windows[0].pid;
const warm = [];
for (let i=0; i<50; i++) warm.push(await measure());
warm.sort((a,b)=>a-b);
const d = dimmerFixture(process.argv[2]);
d.manager.toggle();
for (let i=0; i<100; i++) d.screen.emit('display-metrics-changed');
await delay(150);
console.log({cold, warmP50:warm[25], warmP95:warm[47], ...calls, overlays:d.overlays.length});
d.manager.destroy();
