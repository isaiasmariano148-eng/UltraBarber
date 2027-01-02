'use strict';
const PORTA = String(20000 + (process.pid % 12000)); // porta propria: dois testes ao mesmo tempo nao se misturam
// A client only sees and changes bookings made from their own account or device.
const assert = require('node:assert/strict'); const { spawn } = require('node:child_process'); const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ubcli-')); const B = `http://127.0.0.1:${PORTA}`;
const kid = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], { stdio: 'ignore', env: { ...process.env, PORT: PORTA, HOST: '127.0.0.1', VERCEL: '', UB_DB_PATH: path.join(tmp, 'a.sqlite'), UB_DISABLE_RATE_LIMIT: '1', UB_VAULT_SECRET: '', RESEND_API_KEY: '', UB_CLOUD_URL: 'http://127.0.0.1:9', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' } });
function person() {
  const H = { 'Content-Type': 'application/json' };
  return async (m, u, b) => {
    const r = await fetch(B + u, { method: m, headers: H, body: b && JSON.stringify(b), redirect: 'manual' });
    const set = r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')); if (set.length) H.cookie = set.join('; ');
    return { http: r.status, cookies: r.headers.getSetCookie(), location: r.headers.get('location'), ...(await r.json().catch(() => ({}))) };
  };
}
(async () => {
  for (let i = 0; i < 60; i++) { try { await fetch(`${B}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const owner = person(), ana = person(), thief = person();
  const reg = await owner('POST', '/api/auth/register', { email: 'dono@teste.org', password: 'Fix2026!Prova', name: 'Dono', shop_name: 'Loja' }); const uid = reg.user.id;
  await owner('POST', '/api/demo/seed', {});
  const shop = await ana('GET', `/api/public/shop?uid=${uid}`); const sv = shop.services[0].id;
  const day = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
  const slots = await ana('GET', `/api/public/slots?uid=${uid}&date=${day}&service_ids=${sv}`); const free = slots.slots.filter((s) => s.available);
  const book = (who, i) => who('POST', '/api/public/book', { uid, service_ids: [sv], barber_id: 0, scheduled_at: free[i].time ? `${day}T${free[i].time}` : free[i].scheduled_at || free[i].start, client_name: 'Ana Souza', client_phone: '32988887777', prepay_method: 'na_barbearia' });
  const a1 = await book(ana, 0); assert.equal(a1.http, 201, JSON.stringify(a1)); const id = a1.appointment.id; const key = a1.booking_key; assert.equal(key.length, 48);
  // Someone who knows the booking number and even the phone cannot touch it
  await thief('POST', '/api/public/client/register', { name: 'Falso', email: 'falso@teste.org', phone: '32988887777', password: 'abcdef1' });
  assert.equal((await thief('GET', `/api/public/client/me?uid=${uid}`)).history.length, 0);
  for (const [u, b] of [[`/api/public/book/${id}/cancel`, { client_phone: '32988887777' }], [`/api/public/book/${id}/confirm-pix`, {}], ['/api/public/appointment/respond-cancel', { appointment_id: id, accept: true }], ['/api/public/appointment/rate', { appointment_id: id, rating: 1 }]]) assert.equal((await thief('POST', u, b)).http, 403, u);
  assert.equal((await thief('POST', '/api/public/client/claim', { bookings: [{ id, key: 'x' }] })).claimed, 0);
  assert.notEqual((await thief('POST', '/api/public/client/google', { email: 'ana@teste.org' })).http, 200);
  // Ana creates an account, brings the booking, says she paid, answers and rates
  await ana('POST', '/api/public/client/register', { name: 'Ana', email: 'ana@teste.org', phone: '32988887777', password: 'abcdef1' });
  assert.equal((await ana('POST', '/api/public/client/claim', { bookings: [{ id, key }] })).claimed, 1);
  assert.equal((await ana('GET', `/api/public/client/me?uid=${uid}`)).history.length, 1);
  assert.equal((await ana('POST', `/api/public/book/${id}/confirm-pix`, {})).prepay_status, 'pix_informado');
  assert.equal((await ana('POST', '/api/public/appointment/rate', { appointment_id: id, rating: 5 })).http, 409);
  assert.equal((await ana('POST', '/api/public/appointment/respond-cancel', { appointment_id: id, accept: false })).canceled, false);
  assert.equal((await ana('POST', `/api/public/book/${id}/cancel`, {})).http, 200);
  // Without an account, the key kept on the device is enough
  const a2 = await book(person(), 0); assert.equal((await person()('POST', `/api/public/book/${a2.appointment.id}/cancel`, { booking_key: a2.booking_key })).http, 200);
  // The recovery code is never shown on screen
  const rec = await person()('POST', '/api/public/client/recover/request', { email: 'ana@teste.org' }); assert.equal(rec.http, 503); assert.ok(!/\d{6}/.test(JSON.stringify(rec.error)) && !('dev_preview_code' in rec));
  assert.equal((await person()('POST', '/api/public/client/recover/confirm', { email: 'ana@teste.org', code: '123456', new_password: 'abcdef2' })).http, 400);
  // Google sign-in really goes to Google, and only returns to the booking page
  const g = await person()('GET', '/api/auth/google/start?client_return=/agendar/loja-1'); assert.match(g.location, /^https:\/\/accounts\.google\.com\//); assert.ok(g.cookies.some((c) => c.startsWith('ub_oauth_client=%2Fagendar%2Floja-1')));
  const evil = await person()('GET', '/api/auth/google/start?client_return=//evil.test'); assert.ok(evil.cookies.some((c) => c.startsWith('ub_oauth_client=;')));
  console.log('PASS: client accounts and bookings are private');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { kid.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); });
