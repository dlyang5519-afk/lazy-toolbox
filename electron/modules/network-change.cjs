// IP Helper notifies on DHCP, address removal and adapter changes. Cancel on
// a native thread: cancellation can wait for an already queued JS callback.
let addressCallback;
function watchAddresses(changed) {
  if (process.platform !== 'win32') return;
  try {
    const koffi = require('koffi');
    const helper = koffi.load('iphlpapi.dll');
    addressCallback ||= koffi.proto('void __stdcall LazyAddressChanged(void *, void *, int)');
    const watch = helper.func('uint32_t __stdcall NotifyUnicastIpAddressChange(uint16_t, LazyAddressChanged *, void *, uint8_t, _Out_ void **)');
    const cancel = helper.func('uint32_t __stdcall CancelMibChangeNotify2(void *)');
    const handle = [null];
    let timer, stopped = false;
    const callback = koffi.register(() => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(changed, 200);
    }, koffi.pointer(addressCallback));
    if (watch(2, callback, null, 0, handle)) {
      koffi.unregister(callback);
      return;
    }
    return () => new Promise(resolve => {
      stopped = true;
      clearTimeout(timer);
      cancel.async(handle[0], (err, code) => {
        if (!err && !code) koffi.unregister(callback);
        resolve();
      });
    });
  } catch (err) {
    console.warn('[network] using mDNS interface refresh:',err.message);
  }
}
module.exports = { watchAddresses };
