import { randomUUID } from 'node:crypto';

export function createEventStream(lookup) {
  // Retain IDs only. Never replay deleted data or a previous process's events.
  const session = randomUUID() + '_';
  const history = [];
  let seq = 0, version = 0, heartbeat;
  const clients = new Set();
  const draining = new Map();

  function frame(event, value, id) {
    const header = (id == null ? '' : 'id: ' + session + id + '\n') + 'event: ' + event + '\ndata: ';
    const body = JSON.stringify(value);
    // Native clients bound an event to 6 MiB. Outsize desktop drops remain
    // available in the authoritative library, without wedging the SSE cursor.
    if (id && body.length >= (6 << 20) - 128)
      return header + JSON.stringify({clip:{id:value.clip.id}, oversized:true}) + '\n\n';
    return header + body + '\n\n';
  }

  function remove(res) {
    if (clients.delete(res) && !clients.size) clearInterval(heartbeat);
    const waiting = draining.get(res);
    if (waiting) res.off('drain', waiting.resume);
    draining.delete(res);
  }
  function write(res, data) {
    try {
      const backlog = res.writableLength - (draining.get(res)?.buffered || 0);
      if (!res.destroyed && (!res.writableNeedDrain || (backlog < 1024 * 1024 && data[0] !== ':'))) {
        res.write(data);
        return;
      }
    } catch { /* closed during write */ }
    remove(res);
    res.destroy();
  }
  function send(data, clip = false) {
    for (const res of clients) {
      if (!clip || !draining.has(res)) write(res, data);
    }
  }

  // Keep one cursor per slow peer. No copies of files or text wait in JS.
  function replay(res, cursor, connectedAt) {
    draining.delete(res);
    for (const entry of history) {
      if (!clients.has(res)) return;
      if (entry.seq <= cursor || Date.now() - entry.at > 300000) continue;
      if (res.writableNeedDrain) {
        const resume = () => replay(res, cursor, connectedAt);
        draining.set(res, {resume, buffered:res.writableLength});
        res.once('drain', resume);
        return;
      }
      cursor = entry.seq;
      const clip = lookup(entry.id);
      if (clip && (clip.pinned || !clip.expiresAt || clip.expiresAt > Date.now()))
        write(res, frame('clip:created', {clip, source:clip.source, replay:cursor <= connectedAt}, cursor));
    }
  }

  return {
    version: () => session + version,
    connect(req, res) {
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.once('close', () => remove(res));
      res.once('error', () => remove(res));
      if (!clients.size) heartbeat = setInterval(() => send(': keepalive\n\n'), 25000);
      clients.add(res);
      const last = req.headers?.['last-event-id'];
      const cursor = last?.startsWith(session) ? Number(last.slice(session.length)) : seq;
      const from = Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= seq ? cursor : seq;
      write(res, frame('connected', {at:Date.now(), version:session+version}, from));
      if (from < seq) replay(res, from, seq);
    },
    broadcast(event, payload) {
      version++;
      let id;
      if (event === 'clip:created' && lookup) {
        id = ++seq;
        history.push({id:payload.clip.id, seq:id, at:Date.now()});
        if (history.length > 300) history.shift();
      }
      if (clients.size) send(frame(event, payload, id), !!id);
    },
    close() {
      for (const res of clients) { remove(res); res.end(); }
    },
  };
}
