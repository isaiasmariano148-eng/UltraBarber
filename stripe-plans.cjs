'use strict';
// Plan activation from Stripe. Only events signed by Stripe change a plan.
const crypto = require('node:crypto');
const PLAN_IDS = ['plus', 'pro', 'master'];
const DAY = 86400000;
const GRACE_DAYS = 5; // time for the renewal to be charged before the plan ends

function verifySignature(raw, header, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  const parts = String(header).split(',').map((p) => p.trim().split('='));
  const t = Number((parts.find((p) => p[0] === 't') || [])[1]);
  if (!t || Math.abs(nowMs / 1000 - t) > 300) return false;
  const want = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex'));
  return parts.filter((p) => p[0] === 'v1').some((p) => { const got = Buffer.from(String(p[1] || '')); return got.length === want.length && crypto.timingSafeEqual(got, want); });
}

function subscriptionOf(inv) {
  const s = inv.subscription || (inv.parent && inv.parent.subscription_details && inv.parent.subscription_details.subscription) || '';
  return typeof s === 'object' && s ? s.id : String(s || '');
}
function periodEndOf(sub) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  return Number(sub.current_period_end || (item && item.current_period_end) || 0) * 1000;
}

function createStripePlans({ db, nowIso, ensureLicenseRow, signLicenseRecord, evaluateLicense, logAudit }) {
  // Sets the plan everywhere it is read and signs the licence again.
  function setPlan(uid, plan, paidUntilMs, cancelAtEnd = 0) {
    const rec = ensureLicenseRow(uid);
    const next = { ...rec, plan };
    const sig = evaluateLicense(rec).fraud_blocked ? rec.integrity_sig : signLicenseRecord(next);
    db().prepare('UPDATE license_state SET plan = ?, plan_paid_until = ?, cancel_at_period_end = ?, integrity_sig = ?, updated_at = ? WHERE uid = ?')
      .run(plan, paidUntilMs ? new Date(paidUntilMs).toISOString() : null, cancelAtEnd ? 1 : 0, sig, nowIso(), uid);
    db().prepare('UPDATE users SET plan = ? WHERE id = ?').run(plan, uid);
  }

  function apply(event) {
    const o = (event.data && event.data.object) || {};
    if (db().prepare('SELECT 1 AS x FROM stripe_events WHERE id = ?').get(event.id)) return 'repeated';
    const done = (r) => { db().prepare('INSERT INTO stripe_events (id, type, result, created_at) VALUES (?, ?, ?, ?)').run(event.id, event.type, r, nowIso()); return r; };

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const meta = o.metadata || {};
      if (meta.application !== 'ultra_barber' || !PLAN_IDS.includes(meta.edition)) return 'ignored';
      if (!['paid', 'no_payment_required'].includes(o.payment_status)) return 'waiting_payment';
      const ck = db().prepare('SELECT id, uid FROM plan_checkouts WHERE txid = ?').get(String(o.client_reference_id || ''));
      if (!ck) return done('no_account');
      const sub = typeof o.subscription === 'object' && o.subscription ? o.subscription.id : String(o.subscription || '');
      const until = Date.now() + (31 + GRACE_DAYS) * DAY;
      setPlan(ck.uid, meta.edition, until);
      if (sub) {
        db().prepare(`INSERT INTO plan_subscriptions (sub_id, uid, plan, status, created_at) VALUES (?, ?, ?, 'active', ?)
          ON CONFLICT(sub_id) DO UPDATE SET uid = excluded.uid, plan = excluded.plan, status = 'active'`).run(sub, ck.uid, meta.edition, nowIso());
      }
      db().prepare("UPDATE plan_checkouts SET status = 'pago', confirmed_at = ?, receipt_note = 'Stripe' WHERE id = ?").run(nowIso(), ck.id);
      logAudit(ck.uid, 'stripe', 'PLAN_ACTIVATED', 'plan_checkout', ck.id, `plano=${meta.edition}`);
      return done('activated');
    }

    const subId = event.type === 'invoice.paid' ? subscriptionOf(o) : (event.type.startsWith('customer.subscription.') ? String(o.id || '') : '');
    const row = subId && db().prepare('SELECT * FROM plan_subscriptions WHERE sub_id = ?').get(subId);
    if (!row) return 'ignored';
    // An older subscription must not change the plan paid by a newer one.
    const latest = db().prepare("SELECT sub_id FROM plan_subscriptions WHERE uid = ? AND status = 'active' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(row.uid);
    const current = !latest || latest.sub_id === subId;
    if (event.type === 'invoice.paid') {
      const end = Math.max(0, ...((o.lines && o.lines.data) || []).map((l) => Number(l.period && l.period.end) || 0)) * 1000;
      if (current && end) setPlan(row.uid, row.plan, end + GRACE_DAYS * DAY);
      return done('renewed');
    }
    if (event.type === 'customer.subscription.updated') {
      const end = periodEndOf(o);
      const leaving = Boolean(o.cancel_at_period_end || o.cancel_at);
      if (current && end && ['active', 'trialing'].includes(o.status)) setPlan(row.uid, row.plan, end + (leaving ? 0 : GRACE_DAYS * DAY), leaving);
      return done('updated');
    }
    if (event.type === 'customer.subscription.deleted') {
      db().prepare("UPDATE plan_subscriptions SET status = 'ended' WHERE sub_id = ?").run(subId);
      const rec = ensureLicenseRow(row.uid);
      if (current) setPlan(row.uid, row.plan, Math.min(Date.parse(rec.plan_paid_until || '') || Date.now(), periodEndOf(o) || Date.now()), 1);
      return done('ended');
    }
    return 'ignored';
  }

  const activeSubscription = (uid) => db().prepare("SELECT * FROM plan_subscriptions WHERE uid = ? AND status = 'active' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(uid);
  return { apply, setPlan, activeSubscription };
}

module.exports = { verifySignature, createStripePlans };
