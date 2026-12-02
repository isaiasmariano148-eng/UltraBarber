'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc16Ccitt } = require('./pix-emv.cjs');

const tmpDb = path.join(os.tmpdir(), `ultrabarber-test-${Date.now()}.sqlite`);
process.env.UB_DB_PATH = tmpDb;
process.env.UB_DISABLE_RATE_LIMIT = '1';

const { server, db, OFFICIAL_NEXUS_PIX } = require('./server.cjs');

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
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

function verifyEmvCrc(brCode) {
  assert.ok(brCode.startsWith('000201'), 'BR Code must start with 000201');
  const bodyWithoutCrc = brCode.slice(0, -4);
  const actualCrc = brCode.slice(-4);
  const expectedCrc = crc16Ccitt(bodyWithoutCrc);
  assert.equal(actualCrc, expectedCrc, `CRC16 mismatch: ${actualCrc} != ${expectedCrc}`);
}

async function run() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;
  const check = (name) => {
    passed++;
    console.log(`  [PASS ${passed}] ${name}`);
  };

  try {
    // 1. Health & Security Headers
    const h = await req(baseUrl, '/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('x-frame-options'), 'DENY');
    assert.ok((h.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    check('Health endpoint & CSP/security headers');

    // 2. PWA static assets & Android TWA assetlinks
    const man = await req(baseUrl, '/manifest.webmanifest');
    assert.equal(man.status, 200);
    assert.equal(man.json.short_name, 'UltraBarber');
    const sw = await req(baseUrl, '/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('cache-control'), 'no-store');
    const al = await req(baseUrl, '/.well-known/assetlinks.json');
    assert.equal(al.status, 200);
    assert.ok(Array.isArray(al.json));
    check('PWA manifest, service worker (no-store), and TWA assetlinks');

    // 3. Anti-CSRF Origin check
    const csrfRes = await req(baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: { Origin: 'https://evil-site.example' },
      body: { email: 'evil@test.com', name: 'Evil', password: 'password123' }
    });
    assert.equal(csrfRes.status, 403);
    assert.equal(csrfRes.json.error, 'CSRF_ORIGIN_MISMATCH');
    check('Anti-CSRF cross-origin rejection (403)');

    // 4. Register User A + starter seed
    const regA = await req(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'donoA@barber.com', name: 'João A', shop_name: 'Barbearia Alpha', password: 'password123' }
    });
    assert.equal(regA.status, 201);
    const setCookieA = regA.headers.get('set-cookie') || '';
    assert.ok(setCookieA.includes('HttpOnly') && setCookieA.includes('SameSite=Strict'));
    const cookieA = setCookieA.split(';')[0];

    const barbersA = await req(baseUrl, '/api/barbers', { cookie: cookieA });
    const servicesA = await req(baseUrl, '/api/services', { cookie: cookieA });
    assert.equal(barbersA.json.barbers.length, 1);
    assert.equal(servicesA.json.services.length, 4);
    const barberId = barbersA.json.barbers[0].id;
    const serviceId = servicesA.json.services[0].id; // Corte Masculino 3500c / 30min
    check('Register + HttpOnly/SameSite=Strict cookie + starter barber & 4 services');

    // 5. Register User B & Verify Multi-Tenant Isolation
    const regB = await req(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { email: 'donoB@barber.com', name: 'Pedro B', shop_name: 'Barbearia Beta', password: 'password123' }
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];

    const delCross = await req(baseUrl, `/api/barbers/${barberId}`, { method: 'DELETE', cookie: cookieB });
    assert.equal(delCross.status, 404);
    check('Multi-tenant isolation blocks cross-tenant DELETE');

    // 6. Client + Appointment + Double-Booking Conflict (409)
    const cli = await req(baseUrl, '/api/clients', {
      method: 'POST',
      cookie: cookieA,
      body: { name: 'Cliente VIP', phone: '11999990000', notes: 'Degradê navalhado' }
    });
    assert.equal(cli.status, 201);
    const clientId = cli.json.client.id;

    const appt1 = await req(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie: cookieA,
      body: { barber_id: barberId, client_id: clientId, service_id: serviceId, scheduled_at: '2026-12-10T10:00' }
    });
    assert.equal(appt1.status, 201);
    const apptId = appt1.json.appointment.id;

    const apptConflict = await req(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie: cookieA,
      body: { barber_id: barberId, client_id: clientId, service_id: serviceId, scheduled_at: '2026-12-10T10:15' }
    });
    assert.equal(apptConflict.status, 409);
    check('Double-booking overlap rejected with 409 Conflict');

    // 7. Barber Block (Folga/Almoço) Conflict (409)
    const blk = await req(baseUrl, '/api/blocks', {
      method: 'POST',
      cookie: cookieA,
      body: { barber_id: barberId, start_at: '2026-12-10T12:00', end_at: '2026-12-10T13:00', reason: 'Almoço' }
    });
    assert.equal(blk.status, 201);
    const apptBlocked = await req(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie: cookieA,
      body: { barber_id: barberId, client_id: clientId, service_id: serviceId, scheduled_at: '2026-12-10T12:15' }
    });
    assert.equal(apptBlocked.status, 409);
    check('Barber block/folga overlap rejected with 409 Conflict');

    // 8. Atomic Appointment Completion -> Cash + Commission + Loyalty + Duplicate guard
    const comp = await req(baseUrl, `/api/appointments/${apptId}/complete`, {
      method: 'POST',
      cookie: cookieA,
      body: { payment_method: 'pix' }
    });
    assert.equal(comp.status, 200);
    assert.equal(comp.json.price_cents, 3500);
    assert.equal(comp.json.commission_cents, 1750);
    assert.equal(comp.json.net_shop_cents, 1750);
    assert.equal(comp.json.client.loyalty_points, 1);
    assert.equal(comp.json.client.total_visits, 1);

    const compDup = await req(baseUrl, `/api/appointments/${apptId}/complete`, {
      method: 'POST',
      cookie: cookieA,
      body: { payment_method: 'pix' }
    });
    assert.equal(compDup.status, 409);
    check('Atomic completion: cash + 50% commission (1750c) + loyalty (+1) + duplicate guard');

    // 9. Loyalty Redeem (configure target=1, redeem)
    await req(baseUrl, '/api/settings', {
      method: 'PUT',
      cookie: cookieA,
      body: { shop_name: 'Barbearia Alpha', pix_key: '11999990000', pix_merchant_name: 'BARBEARIA ALPHA', loyalty_target: 1 }
    });
    const redeem = await req(baseUrl, `/api/clients/${clientId}/redeem`, { method: 'POST', cookie: cookieA });
    assert.equal(redeem.status, 200);
    assert.equal(redeem.json.client.loyalty_points, 0);
    check('Loyalty reward redemption deducts target points atomically');

    // 10. Inventory + Negative Stock Prevention
    const inv = await req(baseUrl, '/api/inventory', {
      method: 'POST',
      cookie: cookieA,
      body: { name: 'Pomada Matte', sku: 'PM-1', qty: 2, min_qty: 3 }
    });
    assert.equal(inv.status, 201);
    const invId = inv.json.item.id;
    const negRes = await req(baseUrl, `/api/inventory/${invId}/adjust`, {
      method: 'POST',
      cookie: cookieA,
      body: { delta: -5, reason: 'Teste negativo' }
    });
    assert.equal(negRes.status, 400);
    assert.equal(negRes.json.error, 'STOCK_NEGATIVE_NOT_ALLOWED');
    check('Inventory atomic adjust prevents negative stock (400)');

    // 11. Official Support Pix EMV (08909025697 / ISAIAS MARIANO) + Barbershop Chair Pix EMV
    const supPix = await req(baseUrl, '/api/pix/support', {
      method: 'POST',
      body: { amount_cents: 2500, label: 'APOIO25' }
    });
    assert.equal(supPix.status, 200);
    assert.equal(supPix.json.key, OFFICIAL_NEXUS_PIX.key);
    assert.equal(supPix.json.recipient, 'ISAIAS MARIANO');
    verifyEmvCrc(supPix.json.br_code);

    const chairPix = await req(baseUrl, '/api/pix/charge', {
      method: 'POST',
      cookie: cookieA,
      body: { amount_cents: 3500, txid: 'CORTE10' }
    });
    assert.equal(chairPix.status, 200);
    assert.equal(chairPix.json.key, '11999990000');
    verifyEmvCrc(chairPix.json.br_code);
    check('Pix EMV Bacen CRC16-CCITT valid for Support (08909025697) and Chair Checkout');

    // 12. Feedback + LGPD Export
    const fb = await req(baseUrl, '/api/feedback', {
      method: 'POST',
      cookie: cookieA,
      body: { rating: 5, positives: 'Rápido e completo', negatives: '' }
    });
    assert.equal(fb.status, 201);
    const exp = await req(baseUrl, '/api/export/json', { cookie: cookieA });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.app, 'UltraBarber');
    assert.equal(exp.json.clients.length, 1);
    check('Feedback (5 stars) and LGPD JSON portability export');

    console.log(`\nALL_API_TESTS_PASS (${passed}/${passed})`);
  } finally {
    server.close();
    db.close();
    try { fs.unlinkSync(tmpDb); } catch {}
    try { fs.unlinkSync(`${tmpDb}-wal`); } catch {}
    try { fs.unlinkSync(`${tmpDb}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error('TEST_FAILED:', err);
  process.exit(1);
});
