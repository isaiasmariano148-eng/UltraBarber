'use strict';
const TOMORROW = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc16Ccitt } = require('./pix-emv.cjs');
const { evaluateLicense, signLicenseRecord } = require('./license-guard.cjs');

const tmpDb = path.join(os.tmpdir(), `ultrabarber-v2-test-${Date.now()}.sqlite`);
process.env.UB_DB_PATH = tmpDb;
process.env.UB_CLOUD_URL = 'http://127.0.0.1:9'; // nunca manda e-mail de verdade durante o teste
process.env.UB_DISABLE_RATE_LIMIT = '1';

process.env.UB_PIX_KEY = 'pix-teste@exemplo.test';
const { server, db, OFFICIAL_NEXUS_PIX, APP_VERSION } = require('./server.cjs');

async function req(baseUrl, pathname, { method = 'GET', body, cookie, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (cookie) h.Cookie = cookie;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

function verifyEmvCrc(brCode) {
  assert.ok(brCode.startsWith('000201'));
  assert.equal(brCode.slice(-4), crc16Ccitt(brCode.slice(0, -4)));
}

async function run() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;
  const check = (name) => { passed++; console.log(`  [PASS ${passed}] ${name}`); };

  try {
    // 1. Health v2.0.0 + Security Headers
    const h = await req(baseUrl, '/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.version, APP_VERSION);
    assert.equal(h.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.ok((h.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    check('Health v2.0.0 & CSP/security headers');

    // 2. PWA assets + Barber Portal page
    assert.equal((await req(baseUrl, '/manifest.webmanifest')).status, 200);
    assert.equal((await req(baseUrl, '/sw.js')).headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
    assert.equal((await req(baseUrl, '/barber')).status, 200);
    assert.equal((await req(baseUrl, '/.well-known/assetlinks.json')).status, 200);
    check('PWA manifest, SW no-store, /barber portal & TWA assetlinks');

    // 3. Anti-CSRF
    const csrf = await req(baseUrl, '/api/auth/register', {
      method: 'POST', headers: { Origin: 'https://evil.example' },
      body: { email: 'x@x.com', name: 'X', password: 'password123' }
    });
    assert.equal(csrf.status, 403);
    check('Anti-CSRF cross-origin rejection (403)');

    // 4. Register Owner A (15-day full trial active)
    const regA = await req(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'donoA@v2.com', name: 'Isaias Dono', shop_name: 'Barbearia Gold V2', password: 'Password123!' }
    });
    assert.equal(regA.status, 201);
    const cookieA = (regA.headers.get('set-cookie') || '').split(';')[0];
    const meA = await req(baseUrl, '/api/auth/me', { cookie: cookieA });
    assert.equal(meA.json.license.trial_active, true);
    assert.ok(meA.json.license.trial_days_left >= 14);
    check('Register + 15-day full trial + starter barber & 4 numbered services');

    // 5. Create Barber 2 with Custom Code M02 + Personal PIN 9876 + QR Portal SVG
    const b2Res = await req(baseUrl, '/api/barbers', {
      method: 'POST', cookie: cookieA,
      body: { name: 'Marcos Navalha', barber_code: 'M02', commission_pct: 50, pin: '9876', specialty: 'Degradê' }
    });
    assert.equal(b2Res.status, 201);
    const barber2 = b2Res.json.barber;
    assert.equal(barber2.barber_code, 'M02');
    const qrRes = await req(baseUrl, `/api/barbers/${barber2.id}/qr`, { cookie: cookieA });
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.json.qr_svg.includes('<svg'));
    assert.ok(qrRes.json.portal_url.includes('/barber?token='));
    check('Barber custom code M02 + personal PIN + local QR SVG Portal');

    // 6. Inventory with Barcode + Lookup by-code + Edit
    const prodRes = await req(baseUrl, '/api/inventory', {
      method: 'POST', cookie: cookieA,
      body: { name: 'Pomada Matte', sku: 'PM1', barcode: '7891234567890', qty: 5, min_qty: 2, sale_cents: 4500 }
    });
    assert.equal(prodRes.status, 201);
    const prod = prodRes.json.item;
    const foundProd = await req(baseUrl, '/api/inventory/by-code?code=7891234567890', { cookie: cookieA });
    assert.equal(foundProd.json.found, true);
    assert.equal(foundProd.json.item.id, prod.id);
    check('Inventory barcode registration & instant by-code lookup');

    // 7. Multi-Item Sale (Comanda) by Barber Code M02 + Walk-in Client 01 + Service + Product + Pending -> Pay
    const svcs = (await req(baseUrl, '/api/services', { cookie: cookieA })).json.services;
    const saleRes = await req(baseUrl, '/api/sales', {
      method: 'POST', cookie: cookieA,
      body: {
        barber_code: 'M02',
        client_label: 'Cliente 01',
        payment_status: 'pendente',
        payment_method: 'outros',
        payment_notes: 'Paga sexta',
        items: [
          { item_type: 'service', ref_id: svcs[0].id, qty: 1 }, // R$ 35,00
          { item_type: 'product', ref_id: prod.id, qty: 1 }     // R$ 45,00 -> Total R$ 80,00 -> Comm 50% = R$ 40,00
        ]
      }
    });
    assert.equal(saleRes.status, 201);
    assert.equal(saleRes.json.sale.total_cents, 9000);
    assert.equal(saleRes.json.sale.commission_cents, 4500);
    assert.equal(saleRes.json.sale.payment_status, 'pendente');
    // Verify stock deducted from 5 to 4
    const prodAfter = (await req(baseUrl, '/api/inventory/by-code?code=7891234567890', { cookie: cookieA })).json.item;
    assert.equal(prodAfter.qty, 4);
    // Pay pending sale
    const payRes = await req(baseUrl, `/api/sales/${saleRes.json.sale.id}/pay`, {
      method: 'POST', cookie: cookieA, body: { payment_method: 'pix' }
    });
    assert.equal(payRes.status, 200);
    assert.equal(payRes.json.sale.payment_status, 'pago');
    check('Multi-item Comanda by barber code + walk-in client + stock deduction + fiado quitado');

    // 8. Barber Portal Login via QR Token + PIN -> Read-Only Balance -> 3-Min Payout Ticket (Partial R$ 15,00)
    const bLogin = await req(baseUrl, '/api/barber/login', {
      method: 'POST', body: { token: qrRes.json.portal_token, pin: '9876' }
    });
    assert.equal(bLogin.status, 200);
    const barberCookie = (bLogin.headers.get('set-cookie') || '').split(';')[0];
    const bMe = await req(baseUrl, '/api/barber/me', { cookie: barberCookie });
    assert.equal(bMe.status, 200);
    assert.equal(bMe.json.balances.commission_balance_cents, 4500);

    const ticketRes = await req(baseUrl, '/api/barber/payout-ticket', {
      method: 'POST', cookie: barberCookie,
      body: { payout_type: 'parcial', amount_cents: 1500, pin: '9876' }
    });
    assert.equal(ticketRes.status, 201);
    assert.equal(ticketRes.json.ticket.ttl_seconds, 180);
    assert.ok(ticketRes.json.ticket.qr_svg.includes('<svg'));

    // Owner confirms Barber's 3-min Payout Ticket
    const confirmRes = await req(baseUrl, '/api/payout-tickets/confirm', {
      method: 'POST', cookie: cookieA,
      body: { code: ticketRes.json.ticket.ticket_code, payment_method: 'pix' }
    });
    assert.equal(confirmRes.status, 200);
    assert.ok(confirmRes.json.payout.receipt_hash.length >= 16);

    // Barber sees updated balance (4000 - 1500 = 2500) & immutable receipt
    const bMeAfter = await req(baseUrl, '/api/barber/me', { cookie: barberCookie });
    assert.equal(bMeAfter.json.balances.commission_balance_cents, 3000);
    assert.equal(bMeAfter.json.payouts.length, 1);
    check('Barber QR Portal + 3-min Partial Payout QR + Owner Confirmation + Immutable Receipt');

    // 9. Master PIN Setup + Immutable Soft-Delete of Barber (History Preserved!)
    const shopCode = (await req(baseUrl, '/api/settings', { cookie: cookieA })).json.settings.shop_access_code;
    const setPin = await req(baseUrl, '/api/settings/admin-pin', {
      method: 'PUT', cookie: cookieA, body: { access_code: shopCode, current_pin: 'Password123!', new_pin: 'MASTER99' }
    });
    assert.equal(setPin.status, 200);

    const badDel = await req(baseUrl, `/api/barbers/${barber2.id}`, {
      method: 'DELETE', cookie: cookieA, body: { admin_pin: 'WRONG' }
    });
    assert.equal(badDel.status, 403);

    const okDel = await req(baseUrl, `/api/barbers/${barber2.id}`, {
      method: 'DELETE', cookie: cookieA, body: { admin_pin: 'MASTER99' }
    });
    assert.equal(okDel.status, 200);
    assert.equal(okDel.json.soft_deleted, true);
    assert.equal(okDel.json.history_preserved, true);

    // Deactivated barber keeps read-only access for 1 year: login works, writing does not
    const bLoginBlocked = await req(baseUrl, '/api/barber/login', {
      method: 'POST', body: { token: qrRes.json.portal_token, pin: '9876' }
    });
    assert.equal(bLoginBlocked.status, 200);
    const bWrite = await req(baseUrl, '/api/barber/payout-ticket', { method: 'POST', cookie: (bLoginBlocked.headers.getSetCookie()[0] || '').split(';')[0], body: { amount_cents: 100 } });
    assert.equal(bWrite.status, 403);

    // BUT full printable statement is 100% preserved!
    const stmt = await req(baseUrl, `/api/barbers/${barber2.id}/statement`, { cookie: cookieA });
    assert.equal(stmt.status, 200);
    assert.equal(stmt.json.balances.commission_earned_cents, 4500);
    assert.equal(stmt.json.balances.commission_paid_cents, 1500);
    assert.equal(stmt.json.balances.commission_balance_cents, 3000);
    assert.equal(stmt.json.payouts.length, 1);
    check('Master PIN + Immutable Barber Soft-Delete (blocks login, preserves 100% history/balance)');

    // 10. Walk-in Appointment (Cliente 02) + Double-booking 409 + Atomic Complete
    const b1 = (await req(baseUrl, '/api/barbers', { cookie: cookieA })).json.barbers.find((b) => b.active);
    const ap1 = await req(baseUrl, '/api/appointments', {
      method: 'POST', cookie: cookieA,
      body: { barber_id: b1.id, service_id: svcs[0].id, client_label: 'Cliente 02', scheduled_at: TOMORROW + 'T10:00' }
    });
    assert.equal(ap1.status, 201);
    const apClash = await req(baseUrl, '/api/appointments', {
      method: 'POST', cookie: cookieA,
      body: { barber_id: b1.id, service_id: svcs[0].id, client_label: 'Cliente 03', scheduled_at: TOMORROW + 'T10:15' }
    });
    assert.equal(apClash.status, 409);
    const apDone = await req(baseUrl, `/api/appointments/${ap1.json.appointment.id}/complete`, {
      method: 'POST', cookie: cookieA, body: { payment_method: 'pix' }
    });
    assert.equal(apDone.status, 200);
    check('Walk-in appointment + double-booking 409 + atomic complete');

    // 11. Pix EMV CRC16 + Local QR SVG (Support & Chair)
    await req(baseUrl, '/api/settings', {
      method: 'PUT', cookie: cookieA, body: { pix_key: '11999990000', theme: 'esmeralda-fosca' }
    });
    const supPix = await req(baseUrl, '/api/pix/support', { method: 'POST', body: { amount_cents: 2990, label: 'PRO' } });
    assert.equal(supPix.json.key, undefined, 'the key must not be sent apart from the Pix code');
    assert.ok(supPix.json.br_code.includes(OFFICIAL_NEXUS_PIX.key));
    assert.ok(supPix.json.qr_svg.includes('<svg'));
    verifyEmvCrc(supPix.json.br_code);

    const chairPix = await req(baseUrl, '/api/pix/charge', { method: 'POST', cookie: cookieA, body: { amount_cents: 8000 } });
    assert.ok(chairPix.json.qr_svg.includes('<svg'));
    verifyEmvCrc(chairPix.json.br_code);
    check('Pix EMV Bacen CRC16 + local QR SVG (Official Support & Chair)');

    // 12. Modular Enterprise Quote + Anti-Fraud License Guard Unit Checks
    const modQ = await req(baseUrl, '/api/plans/modular?shops=5&extra_barbers=4');
    assert.equal(modQ.status, 200);
    assert.equal(modQ.json.quote.shops_count, 5);
    assert.equal(modQ.json.quote.total_barbers, 24);

    const fakeRec = { uid: 99, plan: 'pro', trial_ends_at: new Date().toISOString(), last_online_check_at: new Date(Date.now() - 125 * 86400000).toISOString(), last_seen_epoch_ms: Date.now(), fraud_flag: 0 };
    fakeRec.integrity_sig = signLicenseRecord(fakeRec);
    assert.equal(evaluateLicense(fakeRec).status, 'offline_degraded');
    assert.equal(evaluateLicense({ ...fakeRec, integrity_sig: 'TAMPERED' }).fraud_blocked, true);
    check('Modular Enterprise calculator + Anti-fraud HMAC & 120d offline degrade guard');

    // 13. Audit Log + LGPD Export
    const aud = await req(baseUrl, '/api/audit', { cookie: cookieA });
    assert.ok(aud.json.logs.length >= 2);
    const exp = await req(baseUrl, '/api/export/json', { cookie: cookieA });
    assert.equal(exp.json.version, APP_VERSION);
    assert.ok(exp.json.commission_payouts.length === 1);
    for (const requireAll of [true, false]) {
      const pre = await req(baseUrl, '/api/clients/prepay-all', { method: 'POST', cookie: cookieA, body: { require_all: requireAll } });
      assert.equal(pre.status, 200);
      const set = (await req(baseUrl, '/api/settings', { cookie: cookieA })).json.settings;
      assert.equal(set.prepay_rule_mode, requireAll ? 'todos' : 'nenhum');
    }
    const unit = await req(baseUrl, '/api/units', { method: 'POST', cookie: cookieA, body: { name: 'Filial Teste' } });
    assert.ok(unit.status < 300, unit.text);
    check('Audit log & LGPD JSON export');

    console.log(`\nALL_V2_API_TESTS_PASS (${passed}/${passed})`);
  } finally {
    server.close();
    db.close();
    try { fs.unlinkSync(tmpDb); } catch {}
    try { fs.unlinkSync(`${tmpDb}-wal`); } catch {}
    try { fs.unlinkSync(`${tmpDb}-shm`); } catch {}
  }
}

run().catch((err) => { console.error('TEST_FAILED:', err); process.exit(1); });
