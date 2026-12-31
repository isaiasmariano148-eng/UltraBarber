'use strict';
const assert = require('node:assert/strict');
const { evaluateLicense, signLicenseRecord } = require('./license-guard.cjs');

const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
const paidUntil30d = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();
const baseRec = {
  uid: 99,
  plan: 'pro',
  trial_ends_at: new Date(nowMs - 86400000).toISOString(),
  last_online_check_at: new Date(nowMs).toISOString(),
  last_seen_epoch_ms: nowMs,
  fraud_flag: 0,
  plan_paid_until: paidUntil30d,
  cancel_at_period_end: 1
};
baseRec.integrity_sig = signLicenseRecord(baseRec);

// Case 1: 10 days after canceling recurrence, user MUST STILL HAVE 100% PRO plan active (20 days left)
const day10 = evaluateLicense(baseRec, nowMs + 10 * 24 * 60 * 60 * 1000);
assert.equal(day10.effective_plan, 'pro', 'Plano pago cancelado deve continuar ativo pelos 30 dias');
assert.equal(day10.cancel_at_period_end, true);
assert.equal(day10.paid_days_left, 20);
assert.match(day10.notice, /Recorrência cancelada/i);

// Case 2: 31 days later (after paid 30-day cycle expires), transitions cleanly to free without charging again
const day31 = evaluateLicense(baseRec, nowMs + 31 * 24 * 60 * 60 * 1000);
assert.equal(day31.effective_plan, 'free', 'Após os 30 dias pagos, deve migrar para free');
assert.equal(day31.paid_days_left, 0);

console.log('ULTRABARBER_30D_RECURRENCE_TESTS_OK');
