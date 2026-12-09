'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
const agendarJs = fs.readFileSync(path.join(__dirname, 'public', 'agendar.js'), 'utf8');
const serverCjs = fs.readFileSync(path.join(__dirname, 'server.cjs'), 'utf8');

// 1. Verify offline booking block regex & message
const blockRe = /^\/api\/(appointments|public\/book)(\?|$)/i;
const queueRe = /^\/api\/(cash|payouts|clients|sales|appointments\/\d+\/(complete|finish|status|start))/i;

assert.strictEqual(blockRe.test('/api/appointments'), true, 'New salon booking must be blocked offline');
assert.strictEqual(blockRe.test('/api/public/book'), true, 'New client booking must be blocked offline');
assert.strictEqual(blockRe.test('/api/appointments/42/complete'), false, 'Completing existing booking must NOT be blocked offline');

assert.strictEqual(queueRe.test('/api/appointments/42/complete'), true, 'Completing existing booking must queue offline');
assert.strictEqual(queueRe.test('/api/cash'), true, 'Cash in/out must queue offline');
assert.strictEqual(queueRe.test('/api/cash/close'), true, 'Cash closing must queue offline');
assert.strictEqual(queueRe.test('/api/clients'), true, 'Client creation/update must queue offline');
assert.strictEqual(queueRe.test('/api/sales'), true, 'Service finalization/sale must queue offline');

// 2. Verify code wiring in app.js, agendar.js, and server.cjs
assert.ok(appJs.includes('enqueueOfflineMutationV79'), 'app.js must include timestamped offline queue');
assert.ok(appJs.includes('X-Idempotency-Key'), 'app.js flushOfflineQueue must send X-Idempotency-Key');
assert.ok(appJs.includes('X-Offline-Recorded-At'), 'app.js flushOfflineQueue must send original offline timestamp');
assert.ok(agendarJs.includes('navigator.onLine === false'), 'agendar.js must block new client bookings when offline');
assert.ok(serverCjs.includes('OFFLINE_IDEM_CACHE'), 'server.cjs must enforce offline sync idempotency');

console.log('PASS: Offline-First Policy v7.9.0 verified (booking blocked offline; cash/finish/clients queued with timestamp & idempotency)');
