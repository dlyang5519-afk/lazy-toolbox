import os from 'node:os';

const VIRTUAL_NAME_PATTERN =
  /(vethernet|wsl|hyper-v|clash|flclash|meta|mihomo|tun|tap|vmware|virtualbox|vbox|tailscale|zerotier|wireguard|bluetooth|loopback|isatap|teredo)/i;

function scoreCandidate(ifaceName, address) {
  let score = 0;
  if (address.startsWith('192.168.')) score += 100;
  else if (address.startsWith('10.')) score += 70;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 60;
  else if (address.startsWith('198.18.') || address.startsWith('198.19.')) score -= 200; // proxy fake-ip range
  else if (address.startsWith('169.254.')) score -= 300; // link-local

  if (VIRTUAL_NAME_PATTERN.test(ifaceName)) {
    score -= 150;
  }
  if (/(wlan|wi-fi|wifi|无线)/i.test(ifaceName)) score += 20;
  if (/(ethernet|以太网)/i.test(ifaceName)) score += 15;

  return score;
}

export function getLanAddresses(port, strict = false) {
  let interfaces;
  try { interfaces = os.networkInterfaces(); }
  catch (err) { if (strict) throw err; return []; }
  const candidates = [];

  for (const [name, list] of Object.entries(interfaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      const isIPv4 = info.family === 'IPv4' || info.family === 4;
      if (!isIPv4 || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      candidates.push({
        name,
        ip: info.address,
        url: `http://${info.address}:${port}`,
        score: scoreCandidate(name, info.address),
        isLikelyVirtual: VIRTUAL_NAME_PATTERN.test(name) || info.address.startsWith('198.18.'),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const unique = [];
  const seen = new Set();
  for (const item of candidates) {
    if (seen.has(item.ip)) continue;
    seen.add(item.ip);
    unique.push(item);
  }

  return unique;
}

export async function generateQrDataUrl(url) {
  try {
    const { default: QRCode } = await import('qrcode');
    return await QRCode.toDataURL(url, {
      margin: 1,
      width: 260,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    });
  } catch (err) {
    console.error('[network] qr generation failed:', err.message);
    return null;
  }
}

// Cache only the encoder work. Interface selection must reflect the current network.
let lastQr;
export async function getNetworkSnapshot(port, preferredIp) {
  const addresses = getLanAddresses(port);
  const selected =
    (preferredIp && addresses.find((a) => a.ip === preferredIp)) ||
    addresses[0] || {
      name: 'localhost',
      ip: '127.0.0.1',
      url: `http://127.0.0.1:${port}`,
      score: 0,
      isLikelyVirtual: true,
    };

  if (lastQr?.url !== selected.url) {
    lastQr = { url: selected.url, value: generateQrDataUrl(selected.url) };
  }
  const entry = lastQr;
  const qrDataUrl = await entry.value;
  if (!qrDataUrl && lastQr === entry) lastQr = null;
  return {
    port,
    selectedUrl: selected.url,
    selectedIp: selected.ip,
    addresses,
    qrDataUrl,
  };
}
