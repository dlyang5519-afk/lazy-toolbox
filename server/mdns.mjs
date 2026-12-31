import { Bonjour } from 'bonjour-service';
import dgram from 'node:dgram';
import { getLanAddresses } from './network.mjs';

// Supply the socket to preserve mDNS TTL while disabling the library's own
// interface interval. Membership is refreshed with the A and TXT records.
class PublisherSocket extends Bonjour {
  constructor(options, warn) {
    const socket = dgram.createSocket({type:'udp4', reuseAddr:true});
    socket.once('listening', () => {
      try { socket.setMulticastTTL(255); } catch (err) { warn(err); }
    });
    super({ ...options, socket }, warn);
  }
}

export function startMdnsBroadcaster({port, native, Publisher = PublisherSocket,
  addresses = () => getLanAddresses(port, true).map(item => item.ip)}) {
  let publisher, previous, stopped = false, retry, failures = 0;
  const warn = err => console.warn('[mdns]', err?.message || err);
  function close() {
    clearTimeout(retry);
    try { publisher?.destroy(); } catch (err) { warn(err); }
    publisher = null;
  }
  function failed(err) {
    close();
    warn(err);
    if (native && !stopped) retry = setTimeout(refresh, Math.min(30000, 1000 * 2 ** failures++));
  }
  function refresh(force = false) {
    if (stopped) return;
    try {
      const ips = addresses();
      const key = ips.join(',');
      if (publisher && previous === key && !force) return;
      close();
      previous = key;
      if (!ips.length) return;
      publisher = new Publisher({ multicast:false }, warn);
      const mdns = publisher.server.mdns;
      mdns.on('error', err => { if (publisher?.server.mdns === mdns) failed(err); });
      mdns.once('ready', () => {
        if (publisher?.server.mdns !== mdns) return;
        try { mdns.update(); failures = 0; } catch (err) { failed(err); }
      });
      publisher.publish({
        name: 'LazyToolbox', type: 'lazytoolbox', port,
        txt: { app:'lazytoolbox', ver:'1.0.0', ip:ips[0] },
      }).on('error', warn);
    } catch (err) { failed(err); }
  }
  refresh();
  const poll = !native && setInterval(refresh, 5000);
  return {refresh, stop() { stopped = true; clearInterval(poll); close(); }};
}
