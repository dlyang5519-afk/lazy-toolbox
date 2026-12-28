import os from 'node:os';
import { isIPv4 } from 'node:net';

const webview = 'https://localhost';
const lan = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/;
const ipv4 = address => address?.replace(/^::ffff:/, '');

export function localAccess(req, res, next) {
  const remote = ipv4(req.socket.remoteAddress);
  const local = ipv4(req.socket.localAddress);
  const host = req.headers.host;
  const port = req.socket.localPort;
  const suffix = port === 80 ? '' : ':' + port;
  const hostname = os.hostname().toLowerCase();
  const hosts = [local, 'localhost', hostname, hostname + '.local'];
  const deny = () => res.status(403).json({ error: '仅允许本机或家庭局域网同源访问' });
  if (!isIPv4(remote) || !lan.test(remote) || !host ||
      !hosts.some(name => name + suffix === host.toLowerCase())) return deny();

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'none'; object-src 'none'");
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  const own = 'http://' + host;
  let referring;
  try { referring = req.headers.referer && new URL(req.headers.referer).origin; }
  catch { return deny(); }

  // An external link may open the UI, but must not fetch data or embed the UI.
  const landing = req.method === 'GET' && req.path === '/' && req.headers['sec-fetch-mode'] === 'navigate';
  const shell = origin === webview || (!origin && referring === webview);
  if (origin && origin !== own && !shell) return deny();
  if (!landing && !shell && ((referring && referring !== own) ||
      (site && site !== 'same-origin' && site !== 'none'))) return deny();
  if (!['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(req.method) &&
      !req.is(['application/json', 'multipart/form-data']) && Number(req.headers['content-length']) !== 0) return deny();

  res.vary('Origin');
  if (shell && origin) {
    res.setHeader('Access-Control-Allow-Origin', webview);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  if (!landing) res.setHeader('Cache-Control', 'no-store');
  next();
}
