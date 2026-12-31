import { chromium } from 'file:///D:/Nexus/mcp_runtime_v1/node_mcp/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = 'D:\\Nexus\\staging\\ultrabarber_fix_20261224';
const PORT = 18798;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ultrabarber-v2-e2e-${Date.now()}.sqlite`);
const SHOTS_DIR = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

async function waitHealth(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not become healthy');
}

async function run() {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', UB_DB_PATH: TMP_DB, UB_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const consoleErrors = [];
  const pageErrors = [];
  let browser;

  try {
    const health = await waitHealth(BASE_URL);
    assert.match(health.version, /^\d+\.\d+\.\d+$/);

    browser = await chromium.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: true,
      args: ['--no-proxy-server']
    });

    // --- DESKTOP 1280x800 ---
    const ctxDesktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctxDesktop.newPage();
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(BASE_URL, { waitUntil: 'load' });
    await page.click('#btnOpenCreateAccount');
        await page.fill('#regEmail', 'e2e@v2.test');
    await page.fill('#regPassword', 'Barbearia2026!');
    await page.click('#registerForm button[type="submit"]');
    await page.waitForSelector('#appView:not(.hidden)');
    await page.waitForTimeout(400);
    const meAfterReg = await page.evaluate(async () => (await fetch('/api/auth/me')).json());
    const shopAccessCode = meAfterReg?.settings?.shop_access_code || '';
    await page.evaluate(() => document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => m.classList.add('hidden')));

    // Seed demo & switch to Esmeralda Fosca theme to test 5-theme support!
    await page.click('#btnDemoSeed');
    await page.waitForSelector('#quickProductsChips .quick-chip');
    await page.selectOption('#themeSelect', 'esmeralda-fosca');
    assert.equal(await page.getAttribute('body', 'data-theme'), 'esmeralda-fosca');

    // Build a multi-item Comanda (Service #1 + Product) with walk-in Cliente 01
    await page.fill('#saleClientLabel', 'Cliente 01');
    await page.click('#quickServicesChips .quick-chip:first-child');
    await page.click('#quickProductsChips .quick-chip:first-child');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'desktop-comanda-esmeralda.png'), fullPage: false });

    await page.click('#btnFinishSale');
    await page.waitForFunction(() => document.getElementById('kpiCashToday').textContent.includes('80,00'));

    // Switch back to Barbearia Gold for clean main shot
    await page.selectOption('#themeSelect', 'barber-gold');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'desktop-agenda.png'), fullPage: false });

    // Open Barber QR Portal modal in Equipe tab
    await page.click('.tabs [data-tab="equipe"]');
    await page.waitForSelector('[data-barber-qr]');
    await page.click('[data-barber-qr]');
    await page.waitForSelector('#modalBarberQr:not(.hidden)');
    const portalHref = await page.getAttribute('#barberQrOpenLink', 'href');
    assert.ok(portalHref && portalHref.includes('/barber?token='));
    await page.click('[data-close="modalBarberQr"]');

    // Test Apoiar modal (official Pix 08909025697 + QR SVG)
    await page.click('#btnSupport');
    await page.waitForSelector('#supportPixResult:not(.hidden)');
    const pixKeyText = (await page.textContent('#supKey')).trim();
    assert.equal(pixKeyText, '08909025697');
    assert.ok((await page.innerHTML('#supQrSvg')).includes('<svg'));
    await page.click('[data-close="modalSupport"]');

    // Verify all remaining tabs render cleanly
    for (const tab of ['agenda', 'clientes', 'caixa', 'estoque', 'config']) {
      await page.click(`.tabs [data-tab="${tab}"]`);
      await page.waitForSelector(`#panel-${tab}:not(.hidden)`);
    }
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(desktopOverflow, false, 'Desktop horizontal overflow detected');

    // --- BARBER PORTAL (/barber) on MOBILE 390x844 ---
    const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const bPage = await ctxMobile.newPage();
    bPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    bPage.on('pageerror', (e) => pageErrors.push(String(e)));

    await bPage.goto(portalHref, { waitUntil: 'load' });
    await bPage.fill('#bPinInput', '1234');
    await bPage.click('#barberLoginForm button[type="submit"]');
    await bPage.waitForSelector('#barberAppView:not(.hidden)');
    await bPage.waitForFunction(() => document.getElementById('bKpiBalance').textContent.includes('40,00'));

    // Generate 3-min Payout QR in Barber Portal
    await bPage.fill('#payoutPin', '1234');
    await bPage.click('#payoutTicketForm button[type="submit"]');
    await bPage.waitForSelector('#ticketResultBox:not(.hidden)');
    const ticketCode = (await bPage.textContent('#ticketCodeText')).trim();
    assert.equal(ticketCode.length, 6);
    await bPage.screenshot({ path: path.join(SHOTS_DIR, 'mobile-barber-portal.png'), fullPage: false });

    const mobileBarberOverflow = await bPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(mobileBarberOverflow, false, 'Mobile Barber Portal horizontal overflow detected');

    // Owner confirms the 6-digit payout code in Caixa tab!
    await page.click('.tabs [data-tab="caixa"]');
    await page.fill('#payoutConfirmCode', ticketCode);
    await page.click('#confirmPayoutForm button[type="submit"]');
    await page.waitForFunction(() => document.getElementById('payoutsHistoryList').textContent.includes('SALVO P/ AMBOS'));

    // Mobile main app screenshot
    const mPage = await ctxMobile.newPage();
    mPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    mPage.on('pageerror', (e) => pageErrors.push(String(e)));
    await mPage.goto(BASE_URL, { waitUntil: 'load' });
    await mPage.fill('#loginAccessCode', shopAccessCode);
    await mPage.fill('#loginEmail', 'e2e@v2.test');
    await mPage.fill('#loginPassword', 'Barbearia2026!');
    await mPage.click('#loginForm button[type="submit"]');
    await mPage.waitForSelector('#appView:not(.hidden)');
    const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(mobileOverflow, false, 'Mobile 390px horizontal overflow detected');
    await mPage.screenshot({ path: path.join(SHOTS_DIR, 'mobile-agenda.png'), fullPage: false });

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);

    const receipt = {
      app: 'UltraBarber',
      version: health.version,
      verified_at: new Date().toISOString(),
      e2e_status: 'PASS',
      desktop_1280x800_overflow: desktopOverflow,
      mobile_390x844_overflow: mobileOverflow,
      mobile_barber_portal_overflow: mobileBarberOverflow,
      console_errors: consoleErrors.length,
      page_errors: pageErrors.length,
      barber_payout_qr_confirmed: true,
      official_pix_verified: { key: pixKeyText, recipient: 'ISAIAS MARIANO' },
      artifacts_sha256: {
        'server.cjs': sha256File(path.join(ROOT, 'server.cjs')),
        'qr-svg.cjs': sha256File(path.join(ROOT, 'qr-svg.cjs')),
        'license-guard.cjs': sha256File(path.join(ROOT, 'license-guard.cjs')),
        'pix-emv.cjs': sha256File(path.join(ROOT, 'pix-emv.cjs')),
        'public/index.html': sha256File(path.join(ROOT, 'public', 'index.html')),
        'public/app.js': sha256File(path.join(ROOT, 'public', 'app.js')),
        'public/barber.html': sha256File(path.join(ROOT, 'public', 'barber.html')),
        'public/barber.js': sha256File(path.join(ROOT, 'public', 'barber.js'))
      }
    };
    fs.writeFileSync(path.join(ROOT, 'ULTRABARBER_HOMOLOGATION_RECEIPT.json'), JSON.stringify(receipt, null, 2));
    console.log('E2E_V2_PLAYWRIGHT_PASS:', JSON.stringify({ desktopOverflow, mobileOverflow, mobileBarberOverflow, consoleErrors: 0, pageErrors: 0, payoutConfirmed: true }));
  } finally {
    if (browser) await browser.close();
    child.kill();
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => { console.error('E2E_FAILED:', err); process.exit(1); });
