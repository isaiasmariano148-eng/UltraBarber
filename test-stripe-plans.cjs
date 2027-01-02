'use strict';
const PORTA = String(20000 + (process.pid % 12000)); // porta propria: dois testes ao mesmo tempo nao se misturam
const assert = require('node:assert/strict'); const crypto = require('node:crypto'); const { spawn } = require('node:child_process'); const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os');
const SECRET = 'whsec_teste_local'; const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ubpay-')); const B = `http://127.0.0.1:${PORTA}`; let n = 0;
const kid = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], { stdio: 'ignore', env: { ...process.env, PORT: PORTA, HOST: '127.0.0.1', VERCEL: '', UB_DB_PATH: path.join(tmp, 'a.sqlite'), UB_DISABLE_RATE_LIMIT: '1', UB_VAULT_SECRET: '', UB_STRIPE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: '', UB_CLOUD_URL: 'http://127.0.0.1:9' } });
const send = async (type, object, { secret = SECRET, id = `evt_${++n}`, t = Math.floor(Date.now() / 1000) } = {}) => { const raw = JSON.stringify({ id, type, data: { object } }); const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex'); const r = await fetch(`${B}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body: raw }); return { status: r.status, ...(await r.json()) }; };
(async () => {
  for (let i = 0; i < 60; i++) { try { await fetch(`${B}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const H = { 'Content-Type': 'application/json' };
  let r = await fetch(`${B}/api/auth/register`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'p@teste.org', password: 'Fix2026!Prova', name: 'P', shop_name: 'P' }) });
  assert.ok(r.status === 201, `cadastro ${r.status}: ${await r.clone().text()}`);
  H.cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const call = async (m, u, b) => { const x = await fetch(B + u, { method: m, headers: H, body: b && JSON.stringify(b) }); return { status: x.status, ...(await x.json()) }; };
  const plan = async () => { const me = await call('GET', '/api/auth/me'); return { u: me.user.plan, l: me.license }; };
  const ck = await call('POST', '/api/plans/checkout', { item_type: 'plan', item_id: 'pro' });
  assert.ok(ck.card_url, `checkout sem link: ${JSON.stringify(ck)}`);
  assert.match(ck.card_url, new RegExp(`^https://buy\\.stripe\\.com/\\w+\\?client_reference_id=${ck.txid}&prefilled_email=p%40teste\\.org$`)); assert.equal(ck.card_auto, true);
  const sess = { client_reference_id: ck.txid, payment_status: 'paid', subscription: 'sub_1', metadata: { application: 'ultra_barber', edition: 'pro' } };
  assert.equal((await send('checkout.session.completed', sess, { secret: 'outro' })).status, 400); assert.equal((await send('checkout.session.completed', sess, { t: 1000 })).status, 400);
  assert.equal((await send('checkout.session.completed', { ...sess, payment_status: 'unpaid' })).result, 'waiting_payment');
  assert.equal((await send('checkout.session.completed', { ...sess, metadata: { application: 'desktop_control_nexus', edition: 'pro' } })).result, 'ignored');
  assert.equal((await plan()).u, 'free');
  assert.equal((await send('checkout.session.completed', sess, { id: 'evt_pay' })).result, 'activated'); assert.equal((await send('checkout.session.completed', sess, { id: 'evt_pay' })).result, 'repeated');
  let p = await plan(); assert.equal(p.u, 'pro'); assert.equal(p.l.effective_plan, 'pro'); assert.equal(p.l.fraud_blocked, false); assert.equal(p.l.limits.max_barbers, 6);
  assert.equal((await call('GET', `/api/plans/checkout/${ck.checkout_id}`)).status, 'pago');
  const end = Math.floor(Date.now() / 1000) + 60 * 86400;
  assert.equal((await send('invoice.paid', { parent: { subscription_details: { subscription: 'sub_1' } }, lines: { data: [{ period: { end } }] } })).result, 'renewed'); assert.equal((await plan()).l.paid_days_left, 65);
  const c = await call('POST', '/api/plans/cancel', {}); assert.equal(c.recurrence_canceled, false); assert.match(c.portal_url, /^https:\/\/billing\.stripe\.com\//);
  await send('customer.subscription.updated', { id: 'sub_1', status: 'active', cancel_at_period_end: true, items: { data: [{ current_period_end: end }] } }); p = await plan(); assert.equal(p.l.cancel_at_period_end, true); assert.equal(p.l.effective_plan, 'pro');
  await send('customer.subscription.deleted', { id: 'sub_1', items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) - 5 }] } }); assert.equal((await plan()).l.effective_plan, 'free');
  assert.equal((await call('GET', '/api/owner/checkouts')).checkouts, null);
  console.log('STRIPE_PLANS_OK');
})().catch((e) => { console.error('FALHOU', e); process.exitCode = 1; }).finally(() => { kid.kill('SIGKILL'); });
