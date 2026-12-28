import { lookup } from 'node:dns';
import { isIPv4, isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';

export function publicIPv4(address) {
  if (!isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || b === 0)) && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 198 && (b === 18 || b === 19));
}

// Check the actual connect address. No second DNS lookup, redirects or pooled sockets.
export function publicRequest(url, { method, headers, body, signal }) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.hostname.includes(':') || (isIP(target.hostname) && !publicIPv4(target.hostname))) {
    throw Error('推送仅支持公网 HTTP(S) 地址');
  }
  const client = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(target, {
      method, headers, signal, family: 4, agent: false,
      lookup(name, _options, callback) {
        lookup(name, { family: 4 }, (error, address) => {
          if (error || !publicIPv4(address)) return callback(error || Error('推送地址不可用'));
          callback(null, address, 4);
        });
      },
    }, res => {
      res.destroy();
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    });
    req.on('error', reject);
    req.end(body);
  });
}
