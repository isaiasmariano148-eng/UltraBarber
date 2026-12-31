'use strict';
// Versioned cloud storage for serverless hosting.
// Every API request runs on the latest revision; a write is confirmed to the user only after the
// cloud accepted it (compare-and-swap). A concurrent write makes the request run again on the new data.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');

const MAX_PACKED_BYTES = 12 * 1024 * 1024;
const OFFLINE_MSG = 'Não foi possível salvar na nuvem agora. Nada foi alterado. Tente de novo em instantes.';

function createCloudStore({ url, key, secret, appId, version, fetchImpl = fetch, readDb, writeDb, changes, onReload = () => {} }) {
  let rev = -1;
  let queue = Promise.resolve();
  const status = { ok: null, rev: -1, last_error: '', last_save_at: '', packed_bytes: 0 };

  async function rpc(fn, payload, timeoutMs) {
    const r = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ p_app: appId, p_secret: secret, ...payload }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) throw new Error(`HTTP_${r.status}`);
    return r.json();
  }

  async function pull() {
    const out = await rpc('app_store_load', { p_have: rev }, 8000);
    if (!out || !out.ok) throw new Error(out && out.error ? out.error : 'load_failed');
    if (out.data) {
      const packed = Buffer.from(out.data, 'base64');
      if (crypto.createHash('sha256').update(packed).digest('hex') !== out.sha256) throw new Error('corrupt');
      writeDb(zlib.gunzipSync(packed));
      onReload();
    }
    rev = out.rev;
    Object.assign(status, { ok: true, rev, last_error: '' });
  }

  async function push() {
    const packed = zlib.gzipSync(readDb(), { level: 6 });
    if (packed.length > MAX_PACKED_BYTES) throw new Error('store_full');
    const out = await rpc('app_store_save', {
      p_rev: rev,
      p_data: packed.toString('base64'),
      p_sha256: crypto.createHash('sha256').update(packed).digest('hex'),
      p_version: version
    }, 15000);
    if (out && out.error === 'conflict') return false;
    if (!out || !out.ok) throw new Error(out && out.error ? out.error : 'save_failed');
    rev = out.rev;
    Object.assign(status, { ok: true, rev, last_error: '', last_save_at: new Date().toISOString(), packed_bytes: packed.length });
    return true;
  }

  // Forget the local copy, so the next request starts from the cloud again.
  function fail(err) {
    rev = -1;
    Object.assign(status, { ok: false, last_error: String(err && err.message).slice(0, 80) });
  }

  function lock(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const parts = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size <= limit) parts.push(c); });
      req.on('end', () => (size > limit ? reject(Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 })) : resolve(Buffer.concat(parts))));
      req.on('error', reject);
    });
  }

  function replayRequest(req, body, attempt) {
    const copy = Readable.from(body.length ? [body] : []);
    const headers = { ...req.headers };
    if (attempt > 0) delete headers['x-idempotency-key'];
    return Object.assign(copy, { method: req.method, url: req.url, headers, socket: req.socket, connection: req.socket, httpVersion: req.httpVersion });
  }

  // Holds the answer in memory until the data is safe.
  function bufferedResponse(req) {
    const headers = new Map(); const parts = []; let done;
    const finished = new Promise((r) => { done = r; });
    const listeners = [];
    const res = {
      req, statusCode: 200, headersSent: false, writableEnded: false,
      setHeader(k, v) { headers.set(String(k).toLowerCase(), [k, v]); return res; },
      getHeader(k) { const h = headers.get(String(k).toLowerCase()); return h && h[1]; },
      removeHeader(k) { headers.delete(String(k).toLowerCase()); },
      writeHead(code, a, b) { res.statusCode = code; const h = b || (typeof a === 'object' ? a : null); if (h) for (const [k, v] of Object.entries(h)) res.setHeader(k, v); res.headersSent = true; return res; },
      write(c) { parts.push(Buffer.from(c)); return true; },
      end(c) { if (c) parts.push(Buffer.from(c)); res.writableEnded = true; for (const f of listeners) f(); done(); return res; },
      on(ev, f) { if (ev === 'finish') listeners.push(f); return res; },
      once(ev, f) { return res.on(ev, f); },
      emit() { return true; }
    };
    return { res, finished, flush(real) { for (const [k, v] of headers.values()) real.setHeader(k, v); real.writeHead(res.statusCode); real.end(Buffer.concat(parts)); } };
  }

  function refuse(res, code, msg) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.writeHead(code);
    res.end(JSON.stringify({ error: msg, cloud_unavailable: code === 503 }));
  }

  async function handle(req, res, handler, maxBody) {
    let body;
    try { body = await readBody(req, maxBody); } catch (e) { return refuse(res, e.status || 400, 'O arquivo ou texto enviado é grande demais.'); }
    return lock(async () => {
      try {
        for (let attempt = 0; attempt < 6; attempt++) {
          await pull();
          const before = changes();
          const out = bufferedResponse(req);
          await handler(replayRequest(req, body, attempt), out.res);
          await out.finished;
          if (changes() === before) return out.flush(res);
          if (await push()) return out.flush(res);
          rev = -1; // someone saved first: reload and run again
          await new Promise((r) => setTimeout(r, 40 + Math.random() * 120 * (attempt + 1)));
        }
        throw new Error('too_many_conflicts');
      } catch (err) {
        fail(err);
        return refuse(res, 503, OFFLINE_MSG);
      }
    });
  }

  // Health checks are frequent, so a recent answer is reused for 30 seconds.
  let checkedAt = 0;
  async function check() {
    if (status.ok && Date.now() - checkedAt < 30000) return { ...status };
    checkedAt = Date.now();
    return lock(async () => { try { await pull(); } catch (e) { fail(e); } return { ...status }; });
  }

  return { handle, check, status };
}

module.exports = { createCloudStore };
