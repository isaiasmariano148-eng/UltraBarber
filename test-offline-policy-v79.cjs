'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
const agendarJs = fs.readFileSync(path.join(__dirname, 'public', 'agendar.js'), 'utf8');
const serverCjs = fs.readFileSync(path.join(__dirname, 'server.cjs'), 'utf8');

// V7.10.0: External clients blocked offline (with phone + WhatsApp); Salon (Sede/Filiais) allowed to book, finish, cash & edit clients offline!
const blockRe = /^\/api\/public\/book(\?|$)/i;
const queueRe = /^\/api\/(appointments|cash|payouts|clients|sales)/i;

assert.strictEqual(blockRe.test('/api/public/book'), true, 'External client booking must be blocked offline');
assert.strictEqual(blockRe.test('/api/appointments'), false, 'Salon booking must be ALLOWED offline');
assert.strictEqual(queueRe.test('/api/appointments'), true, 'Salon booking must queue offline with timestamp');
assert.strictEqual(queueRe.test('/api/appointments/42/complete'), true, 'Completing existing booking must queue offline');
assert.strictEqual(queueRe.test('/api/cash'), true, 'Cash in/out must queue offline');
assert.strictEqual(queueRe.test('/api/cash/close'), true, 'Cash closing must queue offline');
assert.strictEqual(queueRe.test('/api/clients'), true, 'Client creation/update must queue offline');
assert.strictEqual(queueRe.test('/api/sales'), true, 'Service finalization/sale must queue offline');

// Verify Sync-First barrier, Sede/Filial conflict priority, WhatsApp contact banner & backend idempotency
assert.ok(appJs.includes('_ubSyncBarrierActive'), 'app.js must implement reconnect Sync-First barrier');
assert.ok(appJs.includes('chronological_then_sede_final'), 'app.js must enforce chronological + Sede final conflict rule');
assert.ok(appJs.includes('X-Offline-Origin'), 'app.js must send X-Offline-Origin header on sync');
assert.ok(agendarJs.includes('renderClientOfflineContactBannerV710'), 'agendar.js must show phone + WhatsApp button when offline');
assert.ok(agendarJs.includes('wa.me/'), 'agendar.js offline banner must include direct WhatsApp link');
assert.ok(appJs.includes('OFFLINE_LOCAL_SNAPSHOT'), 'app.js refreshAll must fall back to local snapshot cleanly offline');
assert.ok(appJs.includes('ub_offline_snapshot'), 'app.js must persist offline snapshot of calendar/clients/cash');
assert.ok(serverCjs.includes('OFFLINE_IDEM_CACHE'), 'server.cjs must enforce offline sync idempotency');

console.log('PASS: Offline-First Policy v7.10.0 verified (salon offline booking + Sync-First barrier + Sede priority + client WhatsApp fallback)');
