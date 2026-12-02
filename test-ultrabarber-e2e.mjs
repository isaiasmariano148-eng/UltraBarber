import { chromium } from 'file:///D:/Nexus/mcp_runtime_v1/node_mcp/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = 'D:\\RadarNexus\\products\\ultra-barber';
const PORT = 18799;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ultrabarber-e2e-${Date.now()}.sqlite`);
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
    assert.equal(health.ok, true);

    browser = await chromium.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: true
    });

    // --- DESKTOP 1280x800 ---
    const ctxDesktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctxDesktop.newPage();
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.click('#tabAuthRegister');
    await page.fill('#regName', 'Isaias Barber');
    await page.fill('#regShop', 'Barbearia Nexus Gold');
    await page.fill('#regEmail', 'e2e@ultrabarber.test');
    await page.fill('#regPassword', 'Barbearia2026!');
    await page.click('#registerForm button[type="submit"]');
    await page.waitForSelector('#appView:not(.hidden)');

    // Seed demo & verify appointment appears
    await page.click('#btnDemoSeed');
    await page.waitForSelector('[data-complete]');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'desktop-agenda.png'), fullPage: false });

    // Complete appointment in 1 click & verify KPI updates
    await page.click('[data-complete]');
    await page.waitForFunction(() => document.getElementById('kpiCashToday').textContent.includes('35,00'));

    // Check overflow desktop
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(desktopOverflow, false, 'Desktop horizontal overflow detected');

    // Open Apoiar modal & verify official Pix 08909025697
    await page.click('#btnSupport');
    await page.waitForSelector('#supportPixResult:not(.hidden)');
    const pixKeyText = await page.textContent('#supKey');
    const brCodeText = await page.textContent('#supBrCode');
    assert.equal(pixKeyText.trim(), '08909025697');
    assert.ok(brCodeText.startsWith('000201') && brCodeText.includes('ISAIAS MARIANO'));
    await page.click('[data-close="modalSupport"]');

    // Open Avaliar modal & submit 5 stars
    await page.click('#btnRate');
    await page.fill('#ratePos', 'Excelente app de barbearia, tudo funciona!');
    await page.click('#rateForm button[type="submit"]');
    await page.waitForSelector('#modalRate', { state: 'hidden' });

    // Navigate tabs to ensure zero JS errors across all panels
    for (const tab of ['clientes', 'caixa', 'equipe', 'estoque', 'config']) {
      await page.click(`.tabs [data-tab="${tab}"]`);
      await page.waitForSelector(`#panel-${tab}:not(.hidden)`);
    }

    // Toggle theme Daylight and back
    await page.click('#btnTheme');
    const themeLight = await page.getAttribute('body', 'data-theme');
    assert.equal(themeLight, 'daylight');
    await page.click('#btnTheme');

    // --- MOBILE 390x844 ---
    const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mPage = await ctxMobile.newPage();
    mPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    mPage.on('pageerror', (e) => pageErrors.push(String(e)));

    await mPage.goto(BASE_URL, { waitUntil: 'networkidle' });
    await mPage.fill('#loginEmail', 'e2e@ultrabarber.test');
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
      console_errors: consoleErrors.length,
      page_errors: pageErrors.length,
      official_pix_verified: { key: pixKeyText.trim(), recipient: 'ISAIAS MARIANO', emv_prefix: brCodeText.slice(0, 6) },
      artifacts_sha256: {
        'server.cjs': sha256File(path.join(ROOT, 'server.cjs')),
        'pix-emv.cjs': sha256File(path.join(ROOT, 'pix-emv.cjs')),
        'public/index.html': sha256File(path.join(ROOT, 'public', 'index.html')),
        'public/app.js': sha256File(path.join(ROOT, 'public', 'app.js')),
        'public/style.css': sha256File(path.join(ROOT, 'public', 'style.css')),
        'screenshots/desktop-agenda.png': sha256File(path.join(SHOTS_DIR, 'desktop-agenda.png')),
        'screenshots/mobile-agenda.png': sha256File(path.join(SHOTS_DIR, 'mobile-agenda.png'))
      }
    };
    fs.writeFileSync(path.join(ROOT, 'ULTRABARBER_HOMOLOGATION_RECEIPT.json'), JSON.stringify(receipt, null, 2));
    console.log('E2E_PLAYWRIGHT_PASS:', JSON.stringify({
      desktopOverflow,
      mobileOverflow,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      pixKey: pixKeyText.trim()
    }));
  } finally {
    if (browser) await browser.close();
    child.kill();
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
