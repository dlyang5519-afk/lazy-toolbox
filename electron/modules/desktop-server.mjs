import { Worker, parentPort, workerData } from 'node:worker_threads';
import { normalizeDockSettings, DEFAULT_DOCK_SETTINGS } from '../../server/defaults.mjs';

const methods = [
  'getLanUrl', 'getDockSnapshot', 'getDesktopClips', 'getClip', 'getClipsById',
  'updateSettings', 'logWaterQuick', 'checkinReminderSlot', 'createQuickReminder',
  'deleteClipById', 'togglePinClip', 'saveLocalFileClip', 'saveTextClip',
  'ingestDesktopText', 'ingestDesktopImage', 'wake', 'networkChanged',
];
const notifications = ['onNativeNotify', 'onReminderResolved', 'onClipAdded', 'onOpenOnPc', 'onSettingsChanged'];

// Both directions use the same request/reply channel. Only private MessagePorts
// can reach it. The renderer never receives a port or arbitrary method access.
function connect(port, handlers) {
  const pending = new Map();
  let nextId = 0, failure;
  function fail(error) {
    failure = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }
  port.on('error', fail);
  port.on('exit', code => fail(Error('Service exited (' + code + ')')));
  port.on('message', async ({id, method, args, result, error}) => {
    if (!method) {
      const waiter = pending.get(id);
      pending.delete(id);
      if (error) waiter?.reject(error);
      else waiter?.resolve(result);
      return;
    }
    try {
      const value = await handlers[method](...args);
      if (id) port.postMessage({id, result:value});
    } catch (err) {
      if (id) port.postMessage({id, error:err});
      else console.warn('[desktop]', method, err.message);
    }
  });
  return (method, ...args) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const id = ++nextId;
    // Clipboard buffers are disposable, unlike subarrays of Node's shared pool.
    const buf = method === 'ingestDesktopImage' && args[0];
    const transfer = buf && buf.byteOffset === 0 && buf.byteLength === buf.buffer?.byteLength
      && buf.byteLength >= 65536 && buf.buffer instanceof ArrayBuffer;
    try { port.postMessage({id, method, args}, transfer ? [buf.buffer] : []); }
    catch (err) {
      if (err.name !== 'DataCloneError' || !transfer) throw err;
      port.postMessage({id, method, args});
    }
    pending.set(id, { resolve, reject });
  });
}

if (parentPort && workerData?.desktopServer) {
  const { startServer } = await import('../../server/index.mjs');
  const callbacks = Object.fromEntries(notifications.map(method =>
    [method, (...args) => parentPort.postMessage({method, args})]));
  const handlers = {
    async init() {
      const server = await startServer({ ...workerData.options, ...callbacks, takeDrop: key => call('takeDrop', key) });
      for (const name of [...methods, 'stop']) handlers[name] = server[name];
      return {port:server.port, settings:server.getSettings(), uploads:server.getUploadsDir()};
    },
  };
  const call = connect(parentPort, handlers);
}

export async function startDesktopServer(options) {
  const { dataDir, distDir, port, isolated, apkPath, watchNetwork } = options;
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { desktopServer:true, options:{ dataDir, distDir, port, isolated, apkPath, watchNetwork } },
  });
  let settings, closing;
  const call = connect(worker, {
    ...Object.fromEntries(notifications.map(name => [name, (...args) => options[name]?.(...args)])),
    onSettingsChanged(value) { settings = value; options.onSettingsChanged?.(value); },
    takeDrop: options.takeDrop || (() => null),
  });
  // MessagePort preserves order. The service drains admitted writes on stop.
  function invoke(name, ...args) {
    return closing ? Promise.reject(Error('Service closing')) : call(name, ...args);
  }
  try {
    const info = await call('init');
    settings = info.settings;
    worker.once('exit', code => { if (!closing) options.onExit?.(code); });
    return {
      ...Object.fromEntries(methods.map(name => [name, (...args) => invoke(name, ...args)])),
      port:info.port, normalizeDockSettings, DEFAULT_DOCK_SETTINGS,
      getSettings: () => settings,
      getUploadsDir: () => info.uploads,
      stop: () => closing ||= call('stop').finally(() => worker.terminate()),
    };
  } catch (err) {
    await worker.terminate();
    throw err;
  }
}
