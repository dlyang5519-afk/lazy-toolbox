const { fork } = require('node:child_process');

// Idle until IPC closes. No command interpreter, timer or filesystem journal.
function startGuard(onLost) {
  return new Promise((resolve, reject) => {
    const child = fork(__filename, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let ready = false, closed = false;
    const timeout = setTimeout(lost, 5000);
    function stop() {
      closed = true;
      clearTimeout(timeout);
      if (child.connected) child.send('stop', () => {});
    }
    function lost() {
      if (closed) return;
      stop();
      if (ready) onLost();
      else reject(new Error('开启鼠标穿透失败'));
    }
    child.once('error', lost);
    child.once('disconnect', lost);
    child.once('exit', lost);
    child.once('message', message => {
      if (closed || message !== 'ready') return;
      clearTimeout(timeout);
      ready = true;
      resolve({ stop });
    });
  });
}

module.exports = { startGuard };

if (require.main === module && process.send) {
  const owner = process.ppid;
  const manager = require('./windows.cjs').createWindowManager({});
  if (!manager.supported()) process.exit(1);
  let done = false;
  process.on('message', message => {
    if (message !== 'stop') return;
    done = true;
    if (process.connected) process.disconnect();
  });
  process.once('disconnect', async () => {
    if (done) return;
    for (const wait of [0, 100, 500, 2000]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (manager.recoverClickThrough(owner).ok) break;
    }
  });
  process.send('ready', () => {});
}
