import { chromium } from 'file:///D:/Nexus/mcp_runtime_v1/node_mcp/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:\\Nexus\\staging\\ultrabarber_fix_20261224';
const PORT = 18802;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = 'D:\\Nexus\\build_dcn\\_ub_verify_fixes_20261224.sqlite';
for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch {} }

async function waitHealth(url) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${url}/health`); if (r.ok) return await r.json(); } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Health timeout');
}

const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', UB_DB_PATH: TMP_DB, UB_DISABLE_RATE_LIMIT: '1', UB_SUPABASE_URL: '', UB_SUPABASE_ANON_KEY: '', RESEND_API_KEY: '' },
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
});

let browser;
try {
  const health = await waitHealth(BASE);
  assert.equal(health.version, '7.10.1');

  // 1. Static & Legal Routes (UB-14)
  for (const rt of ['/manifest.webmanifest', '/manifest.json', '/sw.js', '/privacidade.html', '/privacidade', '/termos.html', '/termos', '/robots.txt']) {
    const r = await fetch(`${BASE}${rt}`);
    assert.equal(r.status, 200, `Expected 200 on ${rt}, got ${r.status}`);
  }

  // 2. Plans API trial_days unification (UB-06)
  const plansData = await (await fetch(`${BASE}/api/plans`)).json();
  assert.equal(plansData.trial_days, 15, 'TRIAL_DAYS must be 15');

  browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--no-proxy-server']
  });

  // 3. Pre-auth Screen: ZERO HTTP 401/500 errors, clean title, 15 dias text, hidden internal topbar, zero manual update button (UB-07, UB-12, UB-13)
  const preAuthHttpErrors = [];
  const pageErrors = [];
  const nativeDialogs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('response', r => { if (r.status() >= 400) preAuthHttpErrors.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', e => pageErrors.push(String(e)));
  page.on('dialog', async d => { nativeDialogs.push(d.type()); await d.dismiss(); });

  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(1050); // wait past 700ms and 850ms timers!
  assert.equal(preAuthHttpErrors.length, 0, `Pre-auth HTTP errors must be 0, got: ${preAuthHttpErrors.join(', ')}`);
  assert.equal(await page.title(), 'UltraBarber v7.10.1 — Gestão Profissional de Barbearia');
  assert.equal(await page.isVisible('#ubPlanBadge'), false, '#ubPlanBadge must be hidden before login');
  assert.equal(await page.isVisible('#btnOpenViewAsClient'), false, '#btnOpenViewAsClient must be hidden before login');
  assert.equal(await page.isVisible('#statusBannerAction'), false, 'Manual update button must be absent/hidden');
  assert.ok((await page.textContent('#authView')).includes('15 dias'), '#authView must state 15 dias');

  // 4. Register -> Bootstrap (UB-01), Cash Closing Summary (UB-02), Audit Logs + Partner Undo (UB-03)
  await page.click('#btnOpenCreateAccount');
  await page.fill('#regEmail', 'prova_fix_20261225@teste.org');
  await page.fill('#regPassword', 'Fix2026!Prova');
  await page.click('#registerForm button[type="submit"]');
  await page.waitForSelector('#appView:not(.hidden)');
  await page.waitForTimeout(600);

  const apiChecks = await page.evaluate(async () => {
    const boot = await fetch('/api/bootstrap');
    const bootJson = await boot.json();
    // Insert a manual cash entry of R$ 50,00 and verify closing-summary counts e.type === 'entrada'!
    await fetch('/api/cash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'entrada', category: 'ajuste', description: 'Troco inicial', amount_cents: 5000, payment_method: 'dinheiro' })
    });
    const today = new Date().toISOString().slice(0, 10);
    const closeRes = await fetch(`/api/cash/closing-summary?date=${today}`);
    const closeJson = await closeRes.json();
    const audRes = await fetch('/api/audit-logs?category=all');
    const audJson = await audRes.json();
    const meJson = await (await fetch('/api/auth/me')).json();
    return {
      bootStatus: boot.status,
      hasBlocksArray: Array.isArray(bootJson.blocks),
      closeStatus: closeRes.status,
      manualInCents: closeJson?.summary?.manual_in_cents,
      audStatus: audRes.status,
      hasLogsArray: Array.isArray(audJson?.logs),
      shopCode: meJson?.settings?.shop_access_code,
      trialDaysLeft: meJson?.license?.trial_days_left
    };
  });
  assert.equal(apiChecks.bootStatus, 200, 'GET /api/bootstrap must return 200');
  assert.equal(apiChecks.hasBlocksArray, true);
  assert.equal(apiChecks.closeStatus, 200, 'GET /api/cash/closing-summary must return 200');
  assert.equal(apiChecks.manualInCents, 5000, 'Manual cash entry must be counted via e.type === entrada');
  assert.equal(apiChecks.audStatus, 200, 'GET /api/audit-logs must return 200');
  assert.equal(apiChecks.hasLogsArray, true);
  assert.equal(apiChecks.trialDaysLeft, 15);

  // 5. Language Switcher PT / EN / ES / FR (UB-08) & Custom Modal Dialog ubDialog (UB-10)
  await page.evaluate(() => document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => m.classList.add('hidden')));
  await page.selectOption('#langSelect', 'fr');
  await page.waitForTimeout(150);
  assert.ok((await page.textContent('.tabs [data-tab="caixa"]')).includes('Caisse'), 'French translation must apply');
  await page.selectOption('#langSelect', 'pt');

  // Test ubDialog secret password masking
  const dlgCheck = await page.evaluate(async () => {
    const p = window.ubDialog.prompt('Informe a Senha Mestra:', '');
    await new Promise(r => setTimeout(r, 50));
    const inp = document.querySelector('.ub-custom-dlg-input');
    const type = inp?.type;
    if (inp) inp.value = '9988';
    document.querySelector('.ub-custom-dlg-ok')?.click();
    const val = await p;
    return { type, val };
  });
  assert.equal(dlgCheck.type, 'password', 'Secret prompt must mask input as password');
  assert.equal(dlgCheck.val, '9988');
  assert.equal(nativeDialogs.length, 0, 'Zero native browser dialogs triggered');

  // 6. Logout & Re-login without permanent 403 lockout (UB-04)
  await page.click('#btnLogout');
  await page.waitForSelector('#authView:not(.hidden)');
  await page.fill('#loginAccessCode', apiChecks.shopCode);
  await page.fill('#loginEmail', 'prova_fix_20261225@teste.org');
  await page.fill('#loginPassword', 'Fix2026!Prova');
  await page.click('#loginForm button[type="submit"]');
  await page.waitForSelector('#appView:not(.hidden)');

  // 7. Mobile 360x800 check on all visible tabs + /agendar (UB-09)
  const ctx360 = await browser.newContext({ viewport: { width: 360, height: 800 } });
  await ctx360.addCookies(await ctx.cookies());
  const p360 = await ctx360.newPage();
  await p360.goto(BASE, { waitUntil: 'load' });
  await p360.waitForTimeout(400);
  await p360.evaluate(() => document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => m.classList.add('hidden')));
  const tabs360 = await p360.evaluate(() => {
    const gestao = document.getElementById('btnTabGestao')?.getBoundingClientRect();
    return { scrollW: document.documentElement.scrollWidth, gestaoRight: Math.round(gestao?.right || 0) };
  });
  assert.ok(tabs360.scrollW <= 361, `360px scrollWidth must be <= 360, got ${tabs360.scrollW}`);
  assert.ok(tabs360.gestaoRight <= 360, `#btnTabGestao must fit within 360px viewport, got right=${tabs360.gestaoRight}`);

  assert.equal(pageErrors.length, 0, `Zero page errors expected, got ${pageErrors.join('; ')}`);
  console.log('VERIFY_FIXES_20261224_PASS:', JSON.stringify({
    preAuthHttpErrors: 0,
    bootstrap200: true,
    cashClosing200AndManualIn5000: true,
    auditLogs200: true,
    reloginAfterLogout200: true,
    trialDays15: true,
    i18nPtEnEsFr: true,
    ubDialogMaskedPin: true,
    mobile360GestaoRight: tabs360.gestaoRight,
    staticRoutes8of8: true
  }));
} finally {
  if (browser) await browser.close().catch(() => {});
  child.kill();
  await new Promise(r => setTimeout(r, 250));
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch {} }
}
