import { Bonjour } from 'bonjour-service';

/**
 * Publishes _lazytoolbox._tcp.local via mDNS so Android/iOS can auto-discover
 * the PC after DHCP IP changes without re-scanning a QR code.
 */
export function startMdnsBroadcaster({ port, getSelectedIp }) {
  let bonjour = null;
  let service = null;
  try {
    bonjour = new Bonjour();
    const ip = typeof getSelectedIp === 'function' ? getSelectedIp() : '';
    service = bonjour.publish({
      name: 'LazyToolbox',
      type: 'lazytoolbox',
      port: Number(port) || 3838,
      txt: {
        app: 'lazytoolbox',
        ver: '1.0.0',
        ...(ip ? { ip } : {}),
      },
    });
    service.on?.('error', (err) => {
      console.warn('[mdns] publish warning:', err?.message || err);
    });
  } catch (err) {
    console.warn('[mdns] broadcaster unavailable:', err?.message || err);
  }

  return {
    stop() {
      try {
        service?.stop?.();
      } catch {
        // ignore
      }
      try {
        bonjour?.destroy?.();
      } catch {
        // ignore
      }
    },
  };
}
