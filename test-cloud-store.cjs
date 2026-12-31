'use strict';
// Two server instances share one fake cloud: no lost writes, honest failure, data survives a new instance.
const assert = require('node:assert/strict'); const http = require('node:http'); const { spawn } = require('node:child_process');
const crypto = require('node:crypto'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let row = { rev: 0, data: null, sha256: null }, down = false, conflicts = 0;
const cloud = http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => setTimeout(() => {
  if (down) { r.writeHead(402); return r.end('{}'); }
  const p = JSON.parse(b || '{}'); let o;
  if (q.url.endsWith('app_store_load')) o = row.rev === p.p_have || !row.data ? { ok: true, rev: row.rev } : { ok: true, ...row };
  else if (q.url.endsWith('app_store_save')) { if (p.p_rev !== row.rev) { conflicts++; o = { ok: false, error: 'conflict' }; } else { row = { rev: row.rev + 1, data: p.p_data, sha256: p.p_sha256 }; o = { ok: true, rev: row.rev }; } } else { r.writeHead(404); return r.end('{}'); }
  r.end(JSON.stringify(o)); }, 5)); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ubcloud-')); const kids = []; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(port) {
  const k = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], { stdio: 'inherit', env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', VERCEL: '', UB_DB_PATH: path.join(tmp, `${port}.sqlite`), UB_DISABLE_RATE_LIMIT: '1', UB_CLOUD_STORE_FORCE: '1', UB_VAULT_SECRET: crypto.createHash('sha256').update('t').digest('hex'), UB_CLOUD_URL: `http://127.0.0.1:${cloud.address().port}`, UB_CLOUD_ANON_KEY: 'k', RESEND_API_KEY: '' } });
  kids.push(k); for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return `http://127.0.0.1:${port}`; } catch {} await wait(100); } throw new Error('no start');
}
(async () => {
  await new Promise((r) => cloud.listen(0, '127.0.0.1', r));
  const [A, B] = await Promise.all([start(18921), start(18922)]);
  const H = { 'Content-Type': 'application/json' };
  let r = await fetch(`${A}/api/auth/register`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'a@teste.org', password: 'Fix2026!Prova', name: 'A', shop_name: 'A' }) });
  assert.ok(r.ok, await r.text()); const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '); assert.ok(cookie);
  const add = (base, n) => fetch(`${base}/api/clients`, { method: 'POST', headers: { ...H, cookie }, body: JSON.stringify({ name: `Cliente ${n}`, phone: `3299999${1000 + n}` }) });
  const out = await Promise.all(Array.from({ length: 10 }, (_, i) => add(i % 2 ? A : B, i)));
  const saved = out.filter((x) => x.ok).length;
  const list = async (base) => { const j = await (await fetch(`${base}/api/clients`, { headers: { cookie } })).json(); return (j.clients || j).filter((c) => /^Cliente \d+$/.test(c.name)).length; };
  assert.equal(saved, 10); assert.equal(await list(A), 10); assert.equal(await list(B), 10);
  const revBefore = row.rev; await list(A); await list(B); assert.equal(row.rev, revBefore, 'reading must not write');
  down = true; r = await add(A, 50); assert.equal(r.status, 503); assert.equal((await fetch(`${A}/health`)).status, 503);
  down = false; assert.equal(await list(A), 10, 'a refused write must not appear later');
  const C = await start(18923); assert.equal(await list(C), 10, 'a new instance must find the data');
  console.log(`CLOUD_STORE_OK conflicts=${conflicts} rev=${row.rev}`);
})().catch((e) => { console.error('FALHOU', e); process.exitCode = 1; }).finally(() => { kids.forEach((k) => k.kill()); cloud.close(); setTimeout(() => process.exit(), 200); });
