'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { buildPixBrCode } = require('./pix-emv.cjs');
const { generateQrSvg } = require('./qr-svg.cjs');
const {
  TRIAL_DAYS,
  PLANS_CATALOG,
  BOOSTER_PACKAGES,
  getSeasonalPromoLabel,
  calculateModularEnterprisePrice,
  isChristmasSeason,
  signLicenseRecord,
  evaluateLicense,
  checkRemoteUpdate,
  getUpdateCache
} = require('./license-guard.cjs');
const { createCloudStore } = require('./cloud-store.cjs');
const { verifySignature: verifyStripeSignature, createStripePlans } = require('./stripe-plans.cjs');
const os = require('node:os');

const APP_VERSION = '7.18.0';
const PC_DO_CRIADOR = !process.env.VERCEL && process.env.ULTRABARBER_OWNER_DESKTOP === '1'; // regra R18: na nuvem nunca vale
const OWNER_FULL_MODE = !process.env.VERCEL && process.env.UB_OWNER_FULL === '1';
const SERVER_FINGERPRINT = crypto
  .createHash('sha256')
  .update(`${os.hostname()}|${os.platform()}|${os.arch()}`)
  .digest('hex')
  .slice(0, 16)
  .toUpperCase();
const PORT = Number(process.env.PORT || 18790);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = process.env.UB_DB_PATH || (process.env.VERCEL === '1' ? '/tmp/ultrabarber.sqlite' : path.join(__dirname, 'ultrabarber.sqlite'));
const MAX_BODY_BYTES = 512 * 1024; // allows base64 shop logo up to ~180KB
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PAYOUT_TICKET_TTL_MS = 3 * 60 * 1000; // 3 minutes exact

const OFFICIAL_NEXUS_PIX = Object.freeze({
  // Private: lives in the environment, never in the public code or on screen.
  key: String(process.env.UB_PIX_KEY || '').trim(),
  merchant_name: 'ISAIAS MARIANO',
  merchant_city: 'BRASIL',
  txid_prefix: 'NEXUSUB'
});

const VALID_THEMES = ['barber-gold', 'esmeralda-fosca', 'noite-nexus', 'mogno-classico', 'daylight'];
const VALID_PAY_METHODS = ['pix', 'dinheiro', 'cartao_debito', 'cartao_credito', 'outros'];

// --- Database Setup & Safe Migrations ---
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
let db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA cache_size = -16000;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA foreign_keys = ON;');

// --- Cloud Persistence Vault & Real Auth Email OTP (Supabase São Paulo sa-east-1 — 24/7 independent of local PC) ---
const UB_SUPABASE_URL = String(process.env.UB_CLOUD_URL || 'https://njkykzvbnnvwjnmqgqyh.supabase.co').replace(/\/+$/, '');
const UB_SUPABASE_ANON_KEY = String(process.env.UB_CLOUD_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5qa3lrenZibm52d2pubXFncXloIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg3NDk1NzIsImV4cCI6MjExNDMyNTU3Mn0.UlcxoUTg1Vc2nL6ko6XO1kabXZwiUqtWGSUYs824MZQ');
const UB_VAULT_SECRET = String(process.env.UB_VAULT_SECRET || '');
const UB_CLOUD_VAULT_ENABLED = Boolean(UB_SUPABASE_URL && UB_SUPABASE_ANON_KEY && UB_VAULT_SECRET);
const { sendMail, mailReady } = require('./mail.cjs');
const finder = require('./finder.cjs');
const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '');
const RESEND_FROM_EMAIL = String(process.env.RESEND_FROM_EMAIL || 'UltraBarber <onboarding@resend.dev>');

async function deliverBrandedEmail(to, subject, html) {
  if (mailReady()) {
    try { await sendMail({ to, subject, html }); return true; } catch (e) { console.error('[mail]', e.message); }
  }
  if (!RESEND_API_KEY) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({ from: RESEND_FROM_EMAIL, to: [to], subject, html }),
      signal: AbortSignal.timeout(8000)
    });
    return r.ok;
  } catch { return false; }
}

async function sendRealRecoveryEmail(email, shopName) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  // 1) Primary branded transactional email via Resend (if configured)
  if (mailReady() || RESEND_API_KEY) {
    const code = String(crypto.randomInt(100000, 999999));
    const html = `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:20px;background:#0f172a;color:#f8fafc;border-radius:12px;">
            <h2 style="color:#facc15;margin-top:0;">✂️ UltraBarber — Recuperação de Senha</h2>
            <p>Você solicitou a redefinição de senha da conta de gerente (${shopName || 'Sua Barbearia'}).</p>
            <div style="font-size:32px;font-weight:800;letter-spacing:6px;text-align:center;background:#1e293b;padding:16px;border-radius:10px;color:#34d399;margin:18px 0;">${code}</div>
            <p style="font-size:13px;color:#94a3b8;">Este código expira em 15 minutos. Se não foi você, ignore este e-mail.</p>
          </div>`;
    if (await deliverBrandedEmail(cleanEmail, `UltraBarber — Código de recuperação de senha: ${code}`, html)) return { ok: true, provider: 'resend', code };
  }

  // 2) Built-in Live Cloud Email OTP via Supabase Auth (/auth/v1/otp)
  if (UB_SUPABASE_URL && UB_SUPABASE_ANON_KEY) {
    try {
      const r = await fetch(`${UB_SUPABASE_URL}/auth/v1/otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: UB_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${UB_SUPABASE_ANON_KEY}`
        },
        body: JSON.stringify({
          email: cleanEmail,
          create_user: true,
          data: { app_name: 'UltraBarber', shop_name: shopName || 'Sua Barbearia' },
          options: { emailRedirectTo: 'https://ultrabarber-oficial.vercel.app' }
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (r.ok) {
        return { ok: true, provider: 'supabase_otp', code: '' };
      }
      const errJson = await r.json().catch(() => ({}));
      const errMsg = String(errJson?.msg || errJson?.error_description || errJson?.message || '');
      if (r.status === 429 || /rate limit|too many|after \d+ seconds/i.test(errMsg)) {
        return {
          ok: false,
          status: 429,
          error: 'Um e-mail já foi solicitado recentemente para esta conta. Aguarde cerca de 1 a 2 minutos (verifique sua Caixa de Entrada e Spam) antes de pedir outro, ou clique em "Solicitar ajuda".'
        };
      }
      return {
        ok: false,
        status: 503,
        error: `Não foi possível enviar o e-mail de recuperação agora (${errMsg || 'serviço de e-mail indisponível'}). Tente novamente em instantes ou clique em "Solicitar ajuda".`
      };
    } catch {
      return {
        ok: false,
        status: 503,
        error: 'Falha de conexão com o servidor de e-mail. Verifique sua internet e tente novamente ou clique em "Solicitar ajuda".'
      };
    }
  }

  return {
    ok: false,
    status: 503,
    error: 'Serviço de envio de e-mail não configurado no servidor. Clique em "Solicitar ajuda" abaixo.'
  };
}

async function verifySupabaseEmailOtp(email, code) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanCode = String(code || '').trim();
  for (const otpType of ['email', 'magiclink', 'signup']) {
    try {
      const r = await fetch(`${UB_SUPABASE_URL}/auth/v1/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: UB_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${UB_SUPABASE_ANON_KEY}`
        },
        body: JSON.stringify({ email: cleanEmail, token: cleanCode, type: otpType }),
        signal: AbortSignal.timeout(8000)
      });
      if (r.ok) return true;
    } catch {}
  }
  return false;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch]));
}

function mailCard(title, lead, code, foot) {
  return `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:14px;">
    <h2 style="color:#facc15;margin-top:0;">${title}</h2><p>${lead}</p>
    ${code ? `<div style="font-size:30px;font-weight:800;letter-spacing:4px;text-align:center;background:#1e293b;padding:16px;border-radius:10px;color:#34d399;margin:16px 0;font-family:monospace;">${code}</div>` : ''}
    <p style="font-size:13px;color:#cbd5e1;">${foot}</p></div>`;
}

const sendClientCode = (email, name, code) => deliverBrandedEmail(email, `UltraBarber — seu código é ${code}`,
  mailCard(`Olá, ${escapeHtml(name)}!`, 'Digite este código para confirmar seu cadastro:', code, 'Ele vale por 15 minutos. Se não foi você que pediu, ignore este e-mail.'));

async function sendWelcomeVerificationEmail(email, name, shopName, accessCode, verifyUrl) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const safeName = escapeHtml(name || 'Gerente');
  const safeShop = escapeHtml(shopName || 'Sua Barbearia');
  const safeCode = escapeHtml(accessCode || '');
  // 1) Branded custom HTML email via Resend (if configured)
  if (mailReady() || RESEND_API_KEY) {
    const html = mailCard(`Olá, ${safeName}!`, `Digite este código no UltraBarber para abrir a <strong>${safeShop}</strong>:`, safeCode,
      '<strong>Guarde este e-mail.</strong> Este é o seu código único. Você entra com e-mail e senha, e o código só é pedido quando for um aparelho novo. Não passe o código para ninguém. Se não foi você que pediu, ignore este e-mail.');
    if (await deliverBrandedEmail(cleanEmail, `UltraBarber — seu código é ${accessCode}`, html)) return { ok: true, provider: 'mail' };
  }

  // 2) Live Cloud Email via Supabase Auth OTP (/auth/v1/otp) with redirect to /api/auth/verify-email
  if (UB_SUPABASE_URL && UB_SUPABASE_ANON_KEY) {
    try {
      const r = await fetch(`${UB_SUPABASE_URL}/auth/v1/otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: UB_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${UB_SUPABASE_ANON_KEY}`
        },
        body: JSON.stringify({
          email: cleanEmail,
          create_user: true,
          email_redirect_to: verifyUrl,
          options: { email_redirect_to: verifyUrl },
          data: {
            shop_access_code: accessCode,
            shop_name: shopName || 'UltraBarber',
            role: 'gerente',
            verify_url: verifyUrl
          }
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (r.ok) return { ok: true, provider: 'supabase_otp' };
      const errJson = await r.json().catch(() => ({}));
      const errMsg = String(errJson?.msg || errJson?.error_description || errJson?.message || '');
      return { ok: false, provider: 'supabase_otp', error: errMsg || 'EMAIL_DELIVERY_FAILED' };
    } catch {
      return { ok: false, provider: 'supabase_otp', error: 'NETWORK_ERROR' };
    }
  }
  return { ok: false, provider: 'none', error: 'NO_MAILER' };
}

async function callSupabaseRpc(fnName, payload) {
  if (!UB_CLOUD_VAULT_ENABLED) return null;
  try {
    const r = await fetch(`${UB_SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: UB_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${UB_SUPABASE_ANON_KEY}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

const cloudStore = UB_CLOUD_VAULT_ENABLED && (process.env.VERCEL === '1' || process.env.UB_CLOUD_STORE_FORCE === '1')
  ? createCloudStore({
    url: UB_SUPABASE_URL,
    key: UB_SUPABASE_ANON_KEY,
    secret: UB_VAULT_SECRET,
    appId: process.env.UB_CLOUD_APP_ID || 'ultrabarber-prod',
    version: APP_VERSION,
    readDb() { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); return fs.readFileSync(DB_PATH); },
    writeDb(buf) {
      try { db.close(); } catch {}
      for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(DB_PATH + ext); } catch {} }
      fs.writeFileSync(DB_PATH, buf);
      db = new DatabaseSync(DB_PATH);
      db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    },
    changes: () => db.prepare('SELECT total_changes() AS n').get().n,
    onReload: () => migrateSchema()
  })
  : null;

db.exec('PRAGMA busy_timeout = 5000;');

function ensureColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.length === 0) return;
  if (!cols.includes(col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}

function generateShopAccessCode(uid) {
  return `UB-${crypto.createHash('sha256').update(`shop:${uid}:${crypto.randomBytes(4).toString('hex')}`).digest('hex').slice(0, 6).toUpperCase()}`;
}

// Runs at start and after a database arrives from the cloud, so an older copy gains the new columns.
function migrateSchema() {
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  shop_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  email TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'supabase_otp',
  code_hash TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cash_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  closing_date TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  closed_by_name TEXT NOT NULL DEFAULT '',
  closed_by_code TEXT NOT NULL DEFAULT '',
  auto_closed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(uid, closing_date),
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS client_phone_pins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  phone TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  verified_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS barber_sessions (
  token TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shop_settings (
  uid INTEGER PRIMARY KEY,
  shop_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  pix_key TEXT NOT NULL DEFAULT '',
  pix_merchant_name TEXT NOT NULL DEFAULT '',
  pix_city TEXT NOT NULL DEFAULT 'BRASIL',
  loyalty_target INTEGER NOT NULL DEFAULT 10,
  theme TEXT NOT NULL DEFAULT 'barber-gold',
  open_hour TEXT NOT NULL DEFAULT '09:00',
  close_hour TEXT NOT NULL DEFAULT '20:00',
  logo_data_url TEXT NOT NULL DEFAULT '',
  brand_highlight_color TEXT NOT NULL DEFAULT '#d4a64a',
  owner_whatsapp TEXT NOT NULL DEFAULT '',
  whatsapp_webhook_url TEXT NOT NULL DEFAULT '',
  admin_pin_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS barbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  specialty TEXT NOT NULL DEFAULT 'Corte e Barba',
  phone TEXT NOT NULL DEFAULT '',
  pix_key TEXT NOT NULL DEFAULT '',
  commission_pct INTEGER NOT NULL DEFAULT 50,
  pin_hash TEXT NOT NULL DEFAULT '',
  portal_token TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'socio',
  permissions_json TEXT NOT NULL DEFAULT '{}',
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS barber_pwd_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'security',
  title TEXT NOT NULL,
  details TEXT NOT NULL,
  barber_id INTEGER DEFAULT NULL,
  read_flag INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS barber_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'Folga / Intervalo',
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  code_num INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  loyalty_points INTEGER NOT NULL DEFAULT 0,
  total_visits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  client_id INTEGER,
  client_label TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  service_id INTEGER NOT NULL,
  scheduled_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  commission_pct INTEGER NOT NULL DEFAULT 50,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'agendado',
  notes TEXT NOT NULL DEFAULT '',
  completed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id) ON DELETE CASCADE,
  FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  barber_code TEXT NOT NULL DEFAULT '',
  barber_name TEXT NOT NULL DEFAULT '',
  client_id INTEGER,
  client_label TEXT NOT NULL DEFAULT 'Cliente Avulso',
  client_phone TEXT NOT NULL DEFAULT '',
  total_cents INTEGER NOT NULL,
  commission_pct INTEGER NOT NULL DEFAULT 50,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'pago',
  payment_method TEXT NOT NULL DEFAULT 'pix',
  payment_notes TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  appointment_id INTEGER,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id)
);

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL,
  item_type TEXT NOT NULL,
  ref_id INTEGER,
  item_code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_cents INTEGER NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cash_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'pix',
  barber_id INTEGER,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  appointment_id INTEGER,
  sale_id INTEGER,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 0,
  min_qty INTEGER NOT NULL DEFAULT 3,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  sale_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT 'Ajuste manual',
  qty_after INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (item_id) REFERENCES inventory(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS commission_payout_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  ticket_code TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  payout_type TEXT NOT NULL DEFAULT 'total',
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  payment_method TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  confirmed_at TEXT,
  receipt_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id)
);

CREATE TABLE IF NOT EXISTS commission_payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  barber_id INTEGER NOT NULL,
  barber_name TEXT NOT NULL,
  ticket_id INTEGER,
  payout_type TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  payment_method TEXT NOT NULL,
  receipt_hash TEXT NOT NULL,
  paid_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (barber_id) REFERENCES barbers(id)
);

CREATE TABLE IF NOT EXISTS license_state (
  uid INTEGER PRIMARY KEY,
  plan TEXT NOT NULL DEFAULT 'free',
  trial_ends_at TEXT NOT NULL,
  last_online_check_at TEXT NOT NULL,
  last_seen_epoch_ms INTEGER NOT NULL,
  fraud_flag INTEGER NOT NULL DEFAULT 0,
  integrity_sig TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER,
  rating INTEGER NOT NULL,
  positives TEXT NOT NULL DEFAULT '',
  negatives TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_appointments_uid_sched ON appointments(uid, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_sales_uid_barber ON sales(uid, barber_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cash_uid_date ON cash_entries(uid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_clients_uid ON clients(uid);
CREATE INDEX IF NOT EXISTS idx_payouts_uid_barber ON commission_payouts(uid, barber_id);
`);

// Safe column migrations for existing v1.0.0 databases
ensureColumn('shop_settings', 'logo_data_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'brand_highlight_color', "TEXT NOT NULL DEFAULT '#d4a64a'");
ensureColumn('shop_settings', 'owner_whatsapp', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'whatsapp_webhook_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'admin_pin_hash', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'barber_code', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'pin_hash', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'portal_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'birthday', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'owner_birthday', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'birthday', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'avatar_data_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'auto_bday_msg', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('barbers', 'pix_key', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'deleted_at', 'TEXT');
ensureColumn('services', 'code_num', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('inventory', 'barcode', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'client_label', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'client_phone', "TEXT NOT NULL DEFAULT ''");
ensureColumn('cash_entries', 'sale_id', 'INTEGER');
ensureColumn('shop_settings', 'christmas_theme_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'accepted_pay_methods', "TEXT NOT NULL DEFAULT 'pix,cartao_debito,cartao_credito,dinheiro'");
ensureColumn('sales', 'due_date', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sales', 'auto_whatsapp_charge', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('sales', 'alert_days_before', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('sessions', 'partner_id', 'INTEGER DEFAULT NULL');
ensureColumn('barbers', 'email', "TEXT NOT NULL DEFAULT ''");
ensureColumn('barbers', 'cpf', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'cancel_reason', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'canceled_at', 'TEXT DEFAULT NULL');
ensureColumn('appointments', 'cancel_requested_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'cancel_request_reason', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'client_declined_cancel', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('appointments', 'client_confirmed_executed', 'INTEGER DEFAULT NULL');
ensureColumn('appointments', 'client_rating', 'INTEGER DEFAULT NULL');
ensureColumn('appointments', 'client_review_comment', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'client_reviewed_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sales', 'payment_link_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sales', 'last_reminder_sent_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'public_slug', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'amenities_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('shop_settings', 'show_unavailable_amenities', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'client_show_prices', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'client_prepay_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'owner_is_barber', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('services', 'photo_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('services', 'category', "TEXT NOT NULL DEFAULT 'Cortes'");
ensureColumn('barbers', 'avatar_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'phone2', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'email', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'prepay_status', "TEXT NOT NULL DEFAULT 'na_barbearia'");
ensureColumn('appointments', 'prepay_receipt', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'prepay_receipt_img', "TEXT NOT NULL DEFAULT ''");
ensureColumn('appointments', 'booked_via', "TEXT NOT NULL DEFAULT 'painel'");
ensureColumn('shop_settings', 'shop_access_code', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'whatsapp_greeting_msg', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'profit_calc_basis', "TEXT NOT NULL DEFAULT 'liquido'");
ensureColumn('shop_settings', 'profit_deduct_commissions', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('inventory', 'commission_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('inventory', 'commission_pct', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('partners', 'share_pct', 'REAL NOT NULL DEFAULT 0');
ensureColumn('partners', 'unit_id', 'INTEGER DEFAULT NULL');
ensureColumn('partners', 'pwd_reset_requested_at', "TEXT NOT NULL DEFAULT ''");

ensureColumn('shop_settings', 'client_can_pick_barber', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'card_gateway_provider', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'card_checkout_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'client_prepay_required', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'cancel_notice_hours', 'INTEGER NOT NULL DEFAULT 5');
ensureColumn('users', 'deletion_scheduled_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'email_verify_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'email_verify_sent_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'onboarding_completed', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'recovery_email', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'phone', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'recovery_phone', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'cpf', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'birth_date', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'google_linked', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'email_proved', 'INTEGER NOT NULL DEFAULT 0'); // 1 only when the person answered a message sent to the e-mail
ensureColumn('users', 'email_verify_provider', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'email_verify_attempts', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'has_password', 'INTEGER NOT NULL DEFAULT 1'); // 0 = came from Google and did not create one yet
ensureColumn('users', 'lost_json', "TEXT NOT NULL DEFAULT '{}'"); // change of a lost e-mail waiting for its code
ensureColumn('users', 'google_wait', "TEXT NOT NULL DEFAULT ''"); // Google sign-in on a new device, waiting for the access code
ensureColumn('users', 'lost_fails', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'lost_fail_day', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'lat', 'REAL');
ensureColumn('shop_settings', 'lng', 'REAL');
ensureColumn('shop_settings', 'geo_source', "TEXT NOT NULL DEFAULT ''"); // 'aparelho', or the address already looked up
ensureColumn('shop_settings', 'in_directory', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('license_state', 'plan_paid_until', 'TEXT DEFAULT NULL');
ensureColumn('license_state', 'cancel_at_period_end', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'onboarding_draft_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('users', 'code_reveal_fails', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'code_reveal_locked', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'maps_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'phone_is_pix', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'extra_pix_keys_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('shop_settings', 'bank_account_info', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'client_code', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'cpf', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'deleted_at', 'TEXT DEFAULT NULL');
ensureColumn('appointments', 'is_exclusive', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('client_accounts', 'reset_attempts', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('appointments', 'client_account_id', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('appointments', 'client_key_hash', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'min_advance_min', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('shop_settings', 'max_advance_days', 'INTEGER NOT NULL DEFAULT 365');
ensureColumn('shop_settings', 'timezone', "TEXT NOT NULL DEFAULT 'America/Sao_Paulo'");
ensureColumn('shop_settings', 'locale', "TEXT NOT NULL DEFAULT 'pt-BR'");
ensureColumn('shop_settings', 'currency', "TEXT NOT NULL DEFAULT 'BRL'");
ensureColumn('shop_settings', 'prepay_rule_mode', "TEXT NOT NULL DEFAULT 'nenhum'");
ensureColumn('shop_settings', 'client_can_cancel', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'cancel_deadline_unit', "TEXT NOT NULL DEFAULT 'hours'");
ensureColumn('shop_settings', 'cancel_deadline_value', 'INTEGER NOT NULL DEFAULT 2');
ensureColumn('shop_settings', 'cancel_fee_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'cancel_fee_type', "TEXT NOT NULL DEFAULT 'fixed'");
ensureColumn('shop_settings', 'cancel_fee_cents', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'cancel_fee_pct', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'cancel_show_to_client', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'allow_basic_booking', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'auto_cash_close', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('shop_settings', 'auto_cash_close_period', "TEXT NOT NULL DEFAULT 'day'");
ensureColumn('shop_settings', 'auto_cash_close_day', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('shop_settings', 'whatsapp_cloud_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('shop_settings', 'whatsapp_phone_id', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'phone_verified', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  prev_snapshot_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
`);
ensureColumn('audit_logs', 'prev_snapshot_json', "TEXT NOT NULL DEFAULT ''");
try {
  const cntLogs = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c;
  if (cntLogs === 0) {
    db.exec("INSERT INTO audit_logs (uid, actor, action, entity_type, entity_id, details, prev_snapshot_json, created_at) SELECT uid, actor, action, target_type, target_id, details, '', created_at FROM audit_log");
  }
} catch {}
ensureColumn('clients', 'allow_booking_without_prepay', 'INTEGER NOT NULL DEFAULT 0');

db.exec(`
CREATE TABLE IF NOT EXISTS client_cancel_debts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  client_id INTEGER,
  appointment_id INTEGER,
  client_name TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pendente',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  paid_at TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_cancel_debts_uid ON client_cancel_debts(uid, status);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS client_change_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  client_id INTEGER,
  client_name TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  request_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pendente',
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_subscriptions (
  sub_id TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  plan TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS plan_checkouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'plan',
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  txid TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'aguardando_pix',
  receipt_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  confirmed_at TEXT DEFAULT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS branch_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  unit_id INTEGER NOT NULL,
  unit_name TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT 'dono',
  area_label TEXT NOT NULL DEFAULT '',
  read_flag INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_branch_alerts_uid_unit ON branch_alerts(uid, unit_id, read_flag);
`);

// Migrate partners table from global email UNIQUE to per-shop UNIQUE(uid, email) so same email can be partner in multiple shops or owner elsewhere
try {
  const pSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'").get();
  if (pSchema && /email\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(pSchema.sql)) {
    db.exec('BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE partners_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uid INTEGER NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'socio',
        permissions_json TEXT NOT NULL DEFAULT '{}',
        password_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        share_pct REAL NOT NULL DEFAULT 0,
        unit_id INTEGER DEFAULT NULL,
        pwd_reset_requested_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE(uid, email),
        FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO partners_v2 (id, uid, name, email, phone, role, permissions_json, password_hash, active, share_pct, unit_id, pwd_reset_requested_at, created_at)
      SELECT id, uid, name, email, phone, role, permissions_json, password_hash, active, COALESCE(share_pct, 0), unit_id, COALESCE(pwd_reset_requested_at, ''), created_at FROM partners;
      DROP TABLE partners;
      ALTER TABLE partners_v2 RENAME TO partners;
    `);
    db.exec('COMMIT');
  }
} catch { try { db.exec('ROLLBACK'); } catch {} }

// Ensure every existing shop has a unique shop_access_code
try {
  const missingCodes = db.prepare("SELECT uid FROM shop_settings WHERE shop_access_code = '' OR shop_access_code IS NULL").all();
  for (const row of missingCodes) {
    db.prepare('UPDATE shop_settings SET shop_access_code = ? WHERE uid = ?').run(generateShopAccessCode(row.uid), row.uid);
  }
} catch {}
db.exec(`
CREATE TABLE IF NOT EXISTS client_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  phone2 TEXT NOT NULL DEFAULT '',
  birthday TEXT NOT NULL DEFAULT '',
  google_sub TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  reset_code_hash TEXT NOT NULL DEFAULT '',
  reset_expires_at INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS client_sessions (
  token TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (account_id) REFERENCES client_accounts(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS trusted_devices (
  token_hash TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS client_favorites (
  account_id INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  PRIMARY KEY (account_id, uid)
);
CREATE TABLE IF NOT EXISTS community_places (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL, lng REAL,
  photo TEXT NOT NULL DEFAULT '',
  added_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  claim_token TEXT NOT NULL,
  claim_email TEXT NOT NULL DEFAULT '',
  code_hash TEXT NOT NULL DEFAULT '',
  code_sent_at TEXT NOT NULL DEFAULT '',
  code_attempts INTEGER NOT NULL DEFAULT 0,
  confirmed_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS place_reports (
  place_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (place_id, account_id)
);
CREATE TABLE IF NOT EXISTS client_access_sessions (
  token_hash TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS shop_units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  unit_code TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  pix_key TEXT NOT NULL DEFAULT '',
  barber_quota INTEGER NOT NULL DEFAULT 3,
  server_fingerprint TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_inventory_uid_barcode ON inventory(uid, barcode);
CREATE INDEX IF NOT EXISTS idx_sales_pay_token ON sales(payment_link_token);
CREATE INDEX IF NOT EXISTS idx_units_uid ON shop_units(uid);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
CREATE INDEX IF NOT EXISTS idx_barbers_uid_active ON barbers(uid, active);
CREATE INDEX IF NOT EXISTS idx_services_uid_active ON services(uid, active);
CREATE INDEX IF NOT EXISTS idx_partners_uid_active ON partners(uid, active);
CREATE INDEX IF NOT EXISTS idx_appts_uid_status_sched ON appointments(uid, status, scheduled_at);
`);
// After the table exists: before it, a new database would never get these columns.
ensureColumn('shop_units', 'split_mode', "TEXT NOT NULL DEFAULT 'fixed'");
ensureColumn('shop_units', 'split_pct', 'REAL NOT NULL DEFAULT 30');
ensureColumn('shop_units', 'split_services_pct', 'REAL NOT NULL DEFAULT 30');
ensureColumn('shop_units', 'split_products_pct', 'REAL NOT NULL DEFAULT 10');
ensureColumn('shop_units', 'extra_barbers_reallocated', 'INTEGER NOT NULL DEFAULT 0');

// --- Helpers ---
}
migrateSchema();

function nowIso() { return new Date().toISOString(); }
function cleanStr(val, max = 160) {
  return String(val ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
function toInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}
function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}
function verifySecret(secret, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(String(secret), salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function logAudit(uid, actor, action, targetType, targetId, details = '', prevSnapshotJson = '') {
  const ts = nowIso();
  const cActor = cleanStr(actor, 80), cAct = cleanStr(action, 60), cType = cleanStr(targetType, 40), cId = String(targetId ?? ''), cDet = cleanStr(details, 300);
  db.prepare(
    'INSERT INTO audit_log (uid, actor, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(uid, cActor, cAct, cType, cId, cDet, ts);
  try {
    db.prepare(
      'INSERT INTO audit_logs (uid, actor, action, entity_type, entity_id, details, prev_snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(uid, cActor, cAct, cType, cId, cDet, String(prevSnapshotJson || ''), ts);
  } catch {}
}

const authHits = new Map();
function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'local';
}
function checkAuthRateLimit(ip) {
  if (process.env.UB_DISABLE_RATE_LIMIT === '1') return true;
  const now = Date.now();
  const arr = (authHits.get(ip) || []).filter((t) => now - t < 5 * 60 * 1000);
  if (arr.length >= 30) return false;
  arr.push(now);
  authHits.set(ip, arr);
  return true;
}
function isSafePublicHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch { return false; }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function securityHeaders(res, contentType) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
  );
  if (contentType) res.setHeader('Content-Type', contentType);
}

function sendJson(res, status, data, extraHeaders = {}) {
  securityHeaders(res, 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  const raw = JSON.stringify(data);
  const ae = String((res.req && res.req.headers && res.req.headers['accept-encoding']) || '');
  if (raw.length > 1024 && /\bgzip\b/i.test(ae)) {
    try {
      const gz = zlib.gzipSync(raw, { level: 4 });
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.writeHead(status);
      return res.end(gz);
    } catch {}
  }
  res.writeHead(status);
  res.end(raw);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('INVALID_JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

const OFFLINE_IDEM_CACHE = new Map(); // X-Idempotency-Key -> timestamp (prevents duplicate offline sync writes)
const UB_SESSION_SECRET = String(process.env.UB_VAULT_SECRET || process.env.GOOGLE_CLIENT_SECRET || 'ub-session-hmac-stable-v1');

function signSessionToken(prefix, payloadObj) {
  const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', UB_SESSION_SECRET).update(`${prefix}.${b64}`).digest('base64url').slice(0, 32);
  return `${prefix}.${b64}.${sig}`;
}

function verifySessionToken(token, expectedPrefix) {
  // With durable storage the session table decides: a token whose row is gone (logout, other database) is not valid.
  if (cloudStore) return null;
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const expectedSig = crypto.createHmac('sha256', UB_SESSION_SECRET).update(`${parts[0]}.${parts[1]}`).digest('base64url').slice(0, 32);
  if (parts[2].length !== expectedSig.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expectedSig))) return null;
    const obj = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!obj || typeof obj.exp !== 'number' || obj.exp < Date.now()) return null;
    return obj;
  } catch { return null; }
}

function generateEasyShopCode() {
  for (let i = 0; i < 30; i++) {
    const candidate = `UB-${crypto.randomInt(100000, 1000000)}`;
    const exists = db.prepare('SELECT uid FROM shop_settings WHERE upper(shop_access_code) = ?').get(candidate);
    if (!exists) return candidate;
  }
  return `UB-${crypto.randomInt(100000, 1000000)}`;
}

function getSessionUser(req) {
  const token = parseCookies(req).ub_session;
  if (!token || token.length < 20) return null;
  let row = db
    .prepare('SELECT u.id, u.email, u.name, u.shop_name, u.plan, u.password_hash, s.expires_at, s.partner_id FROM sessions s JOIN users u ON u.id = s.uid WHERE s.token = ?')
    .get(token);
  if (row && row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  // Stateless HMAC fallback: NEVER logs out active users when a new version deploys or cold-boots on Vercel!
  if (!row) {
    const parsed = verifySessionToken(token, 's1');
    if (!parsed || !parsed.u) return null;
    let uRow = db.prepare('SELECT id, email, name, shop_name, plan, password_hash FROM users WHERE id = ?').get(parsed.u);
    const sameIdOtherEmail = Boolean(uRow && parsed.e && String(uRow.email).toLowerCase() !== String(parsed.e).toLowerCase());
    if (sameIdOtherEmail) uRow = null;
    if (!uRow && parsed.e) {
      uRow = db.prepare('SELECT id, email, name, shop_name, plan, password_hash FROM users WHERE lower(email) = ?').get(String(parsed.e).toLowerCase());
    }
    if (uRow && parsed.h !== passwordMark(uRow.password_hash)) return null; // the password changed after this session
    if (!uRow && sameIdOtherEmail) return null; // the account changed its e-mail: this session is over, and no empty account is created
    if (!uRow && parsed.e) {
      // Auto-rehydrate user row on cold Vercel lambda from HMAC-verified session token (zero 401 Auth required!)
      try {
        const cleanEmail = String(parsed.e).toLowerCase();
        const fallbackName = String(parsed.n || cleanEmail.split('@')[0] || 'Gerente').slice(0, 80);
        const fallbackShop = String(parsed.s || 'Minha Barbearia').slice(0, 100);
        const info = db.prepare('INSERT OR IGNORE INTO users (email, name, shop_name, password_hash, plan, email_verified, google_linked, onboarding_completed, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, 0, ?)')
          .run(cleanEmail, fallbackName, fallbackShop, hashSecret(crypto.randomBytes(16).toString('hex')), 'free', nowIso());
        uRow = db.prepare('SELECT id, email, name, shop_name, plan, password_hash FROM users WHERE lower(email) = ?').get(cleanEmail);
        if (uRow) {
          seedStarterData(uRow.id, fallbackName, fallbackShop, true);
          const codeToUse = String(parsed.c || '').trim() || generateEasyShopCode();
          db.prepare("UPDATE shop_settings SET shop_access_code = ? WHERE uid = ? AND (shop_access_code IS NULL OR shop_access_code = '')").run(codeToUse, uRow.id);
          ensureLicenseRow(uRow.id, uRow.plan || 'free');
        }
      } catch {}
    }
    if (!uRow) return null;
    row = { ...uRow, expires_at: parsed.exp, partner_id: parsed.p || null };
  }
  let role = 'dono';
  let permissions = { caixa: true, caixa_saida: true, estoque: true, cadastros: true, config: true, clientes_delete: true };
  let displayName = row.name;
  let displayEmail = row.email;
  let unitId = null;
  if (row.partner_id) {
    const p = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(row.partner_id, row.id);
    if (!p) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    role = p.role || 'socio';
    displayName = p.name;
    displayEmail = p.email;
    unitId = p.unit_id || null;
    try { permissions = JSON.parse(p.permissions_json || '{}'); } catch { permissions = {}; }
  }
  return { id: row.id, email: displayEmail, name: displayName, shop_name: row.shop_name, plan: row.plan, password_hash: row.password_hash, role, permissions, unit_id: unitId, partner_id: row.partner_id || null, token };
}

const BARBER_ARCHIVE_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year read-only archive after revocation

function evaluateBarberRevocation(barberRow) {
  const isRevoked = !barberRow.active || Boolean(barberRow.deleted_at);
  if (!isRevoked) return { revoked: false, expired: false, revokedAt: null, archiveExpiresAt: null };
  const revokedAt = barberRow.deleted_at || nowIso();
  const revMs = Date.parse(revokedAt);
  const expMs = Number.isFinite(revMs) ? (revMs + BARBER_ARCHIVE_TTL_MS) : (Date.now() + BARBER_ARCHIVE_TTL_MS);
  const expired = Date.now() > expMs;
  return { revoked: true, expired, revokedAt, archiveExpiresAt: new Date(expMs).toISOString() };
}

function getBarberSession(req) {
  const token = parseCookies(req).ub_barber_session;
  if (!token || token.length < 20) return null;
  const row = db
    .prepare(
      `SELECT bs.uid, bs.barber_id, bs.expires_at, b.name, b.barber_code, b.commission_pct, b.active, b.deleted_at, s.shop_name, s.logo_data_url, s.theme
       FROM barber_sessions bs
       JOIN barbers b ON b.id = bs.barber_id
       JOIN shop_settings s ON s.uid = bs.uid
       WHERE bs.token = ?`
    )
    .get(token);
  if (!row || row.expires_at < Date.now()) {
    if (row) db.prepare('DELETE FROM barber_sessions WHERE token = ?').run(token);
    return null;
  }
  const rev = evaluateBarberRevocation(row);
  if (rev.expired) {
    db.prepare('DELETE FROM barber_sessions WHERE token = ?').run(token);
    return null;
  }
  return { ...row, _rev: rev };
}

const passwordMark = (hash) => crypto.createHash('sha256').update(String(hash || '')).digest('hex').slice(0, 16);
function createOwnerSession(uid, req, partnerId = null) {
  const exp = Date.now() + SESSION_TTL_MS;
  const uRow = db.prepare('SELECT email, name, shop_name, password_hash FROM users WHERE id = ?').get(uid);
  const sRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid);
  const token = signSessionToken('s1', {
    u: uid,
    e: uRow?.email || '',
    n: uRow?.name || '',
    s: uRow?.shop_name || '',
    c: sRow?.shop_access_code || '',
    p: partnerId || null,
    h: passwordMark(uRow?.password_hash),
    exp
  });
  db.prepare('INSERT OR REPLACE INTO sessions (token, uid, expires_at, partner_id) VALUES (?, ?, ?, ?)').run(token, uid, exp, partnerId);
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  // SameSite=Lax is REQUIRED for Google OAuth cross-site redirects and Android TWA session persistence!
  return `ub_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
}

function createBarberSession(uid, barberId, req) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO barber_sessions (token, uid, barber_id, expires_at) VALUES (?, ?, ?, ?)').run(token, uid, barberId, Date.now() + SESSION_TTL_MS);
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  return `ub_barber_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
}

function verifyAdminPin(user, pinInput) {
  const pin = String(pinInput || '');
  if (!pin) return false;
  const s = db.prepare('SELECT admin_pin_hash FROM shop_settings WHERE uid = ?').get(user.id);
  if (s && s.admin_pin_hash) return verifySecret(pin, s.admin_pin_hash);
  // Default fallback: owner's login password until custom Master PIN is set
  return verifySecret(pin, user.password_hash);
}

function ensureLicenseRow(uid, plan = 'free') {
  let rec = db.prepare('SELECT * FROM license_state WHERE uid = ?').get(uid);
  if (!rec) {
    const now = Date.now();
    const ts = nowIso();
    const trialEnds = new Date(now + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    rec = {
      uid,
      plan,
      trial_ends_at: trialEnds,
      last_online_check_at: ts,
      last_seen_epoch_ms: now,
      fraud_flag: 0
    };
    const sig = signLicenseRecord(rec);
    db.prepare(
      'INSERT INTO license_state (uid, plan, trial_ends_at, last_online_check_at, last_seen_epoch_ms, fraud_flag, integrity_sig, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
    ).run(uid, plan, trialEnds, ts, now, sig, ts);
    rec.integrity_sig = sig;
  }
  return rec;
}

const STRIPE_WEBHOOK_SECRET = String(process.env.UB_STRIPE_WEBHOOK_SECRET || '');
const STRIPE_PORTAL_URL = 'https://billing.stripe.com/p/login/cNi6oJ3Bh8WF4hNbsj9ws00';
const OWNER_EMAIL = String(process.env.UB_OWNER_EMAIL || '').trim().toLowerCase();
const stripePlans = createStripePlans({ db: () => db, nowIso, ensureLicenseRow, signLicenseRecord, evaluateLicense, logAudit });

function touchLicenseOnlineCheck(uid, onlineSuccess) {
  const rec = ensureLicenseRow(uid);
  const ev = evaluateLicense(rec);
  if (ev.fraud_blocked) return ev; // never overwrite a fraud-blocked signature automatically
  const now = Date.now();
  const nextOnline = onlineSuccess ? nowIso() : rec.last_online_check_at;
  const nextSeen = Math.max(rec.last_seen_epoch_ms, now);
  const updated = { ...rec, last_online_check_at: nextOnline, last_seen_epoch_ms: nextSeen };
  const sig = signLicenseRecord(updated);
  db.prepare('UPDATE license_state SET last_online_check_at = ?, last_seen_epoch_ms = ?, integrity_sig = ?, updated_at = ? WHERE uid = ?')
    .run(nextOnline, nextSeen, sig, nowIso(), uid);
  return evaluateLicense({ ...updated, integrity_sig: sig });
}

function getBarberBalances(uid, barberId) {
  const earned = db
    .prepare("SELECT COALESCE(SUM(commission_cents), 0) AS c, COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS gross FROM sales WHERE uid = ? AND barber_id = ?")
    .get(uid, barberId);
  const paid = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS c FROM commission_payouts WHERE uid = ? AND barber_id = ?')
    .get(uid, barberId);
  const totalEarned = earned.c || 0;
  const totalPaid = paid.c || 0;
  return {
    sales_count: earned.n || 0,
    gross_cents: earned.gross || 0,
    commission_earned_cents: totalEarned,
    commission_paid_cents: totalPaid,
    commission_balance_cents: Math.max(0, totalEarned - totalPaid)
  };
}

function parseIsoMs(iso) {
  const ms = Date.parse(String(iso || ''));
  return Number.isFinite(ms) ? ms : NaN;
}

function localDateStr(d = new Date(), tz = 'America/Sao_Paulo') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch {}
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localDateTimeStr(d = new Date(), tz = 'America/Sao_Paulo') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')}T${hh}:${get('minute')}`;
  } catch {}
  const pad = (n) => String(n).padStart(2, '0');
  return `${localDateStr(d, tz)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getBookingWindowConfig(uid, reqTz = '') {
  const cfg = db.prepare('SELECT min_advance_min, max_advance_days, timezone FROM shop_settings WHERE uid = ?').get(uid) || {};
  const tz = cleanStr(reqTz || cfg.timezone || 'America/Sao_Paulo', 60);
  const minAdvanceMin = Math.max(5, Math.min(1440, toInt(cfg.min_advance_min, 30)));
  const maxAdvanceDays = Math.max(1, Math.min(365, toInt(cfg.max_advance_days, 365)));
  const todayStr = localDateStr(new Date(), tz);
  const maxD = new Date(Date.now() + maxAdvanceDays * 86400000);
  const maxDateStr = localDateStr(maxD, tz);
  return { minAdvanceMin, maxAdvanceDays, todayStr, maxDateStr, tz };
}

function getPlanDailyBookingCap(plan) {
  const p = String(plan || 'free').toLowerCase();
  if (['master', 'pro_master', 'enterprise', 'empresas'].includes(p)) {
    return { maxPerDay: 3, thirdRequiresPrepay: true };
  }
  if (['plus', 'pro'].includes(p)) {
    return { maxPerDay: 2, thirdRequiresPrepay: false };
  }
  return { maxPerDay: 1, thirdRequiresPrepay: false };
}

function findClientPrepayExemption(uid, clientPhone, clientEmail) {
  const digits = String(clientPhone || '').replace(/\D/g, '');
  let cli = null;
  if (digits.length >= 8) {
    const allCli = db.prepare('SELECT * FROM clients WHERE uid = ?').all(uid);
    cli = allCli.find((c) => String(c.phone || '').replace(/\D/g, '').endsWith(digits.slice(-8))) || null;
  }
  if (!cli && clientEmail) {
    cli = db.prepare('SELECT * FROM clients WHERE uid = ? AND lower(email) = ?').get(uid, String(clientEmail).toLowerCase()) || null;
  }
  return { client: cli, exempt: Boolean(cli && cli.allow_booking_without_prepay === 1) };
}

function countClientActiveBookingsOnDate(uid, dateStr, clientPhone, clientEmail) {
  const digits = String(clientPhone || '').replace(/\D/g, '');
  const email = String(clientEmail || '').trim().toLowerCase();
  const rows = db.prepare(
    "SELECT id, client_phone, client_id FROM appointments WHERE uid = ? AND substr(scheduled_at, 1, 10) = ? AND status NOT IN ('cancelado')"
  ).all(uid, dateStr);
  let count = 0;
  for (const r of rows) {
    const rDigits = String(r.client_phone || '').replace(/\D/g, '');
    if (digits.length >= 8 && rDigits.length >= 8 && rDigits.endsWith(digits.slice(-8))) {
      count += 1;
      continue;
    }
    if (email && r.client_id) {
      const c = db.prepare('SELECT email FROM clients WHERE id = ?').get(r.client_id);
      if (c && String(c.email || '').toLowerCase() === email) count += 1;
    }
  }
  return count;
}

function getCancelPolicy(s) {
  const canCancel = s.client_can_cancel !== 0;
  const unit = ['minutes', 'hours', 'days'].includes(s.cancel_deadline_unit) ? s.cancel_deadline_unit : 'hours';
  const rawVal = toInt(s.cancel_deadline_value, unit === 'days' ? 1 : (unit === 'minutes' ? 30 : Math.max(1, toInt(s.cancel_notice_hours, 2))));
  const value = unit === 'days' ? Math.max(1, Math.min(3, rawVal)) : (unit === 'minutes' ? Math.max(30, Math.min(180, rawVal)) : Math.max(1, Math.min(10, rawVal)));
  const deadlineMs = unit === 'days' ? value * 24 * 60 * 60000 : (unit === 'minutes' ? value * 60000 : value * 60 * 60000);
  const feeEnabled = s.cancel_fee_enabled === 1;
  const feeType = s.cancel_fee_type === 'percent' ? 'percent' : 'fixed';
  const feeCents = Math.max(0, toInt(s.cancel_fee_cents, 0));
  const feePct = Math.max(0, Math.min(100, toInt(s.cancel_fee_pct, 0)));
  const deadlineLabel = unit === 'days' ? `${value} dia(s)` : (unit === 'minutes' ? `${value} minutos` : `${value} hora(s)`);
  return { canCancel, unit, value, deadlineMs, deadlineLabel, feeEnabled, feeType, feeCents, feePct };
}

function computeCancelFeeCents(policy, priceCents) {
  if (!policy.feeEnabled) return 0;
  if (policy.feeType === 'percent') {
    return Math.round((Math.max(0, Number(priceCents || 0)) * policy.feePct) / 100);
  }
  return policy.feeCents;
}

const BARBER_BUFFER_MIN = 10; // 10 min breathing/sanitization buffer between appointments

function hasBarberConflict(uid, barberId, startMs, endMs, excludeApptId = null) {
  const appts = db
    .prepare("SELECT id, scheduled_at, duration_min FROM appointments WHERE uid = ? AND barber_id = ? AND status IN ('agendado', 'confirmado', 'em_execucao')")
    .all(uid, barberId);
  const reqEndWithBuf = endMs + BARBER_BUFFER_MIN * 60000;
  for (const a of appts) {
    if (excludeApptId && a.id === excludeApptId) continue;
    const aStart = parseIsoMs(a.scheduled_at);
    const aEnd = aStart + (a.duration_min + BARBER_BUFFER_MIN) * 60000;
    if (Number.isFinite(aStart) && startMs < aEnd && aStart < reqEndWithBuf) {
      return { conflict: true, type: 'appointment', id: a.id, at: a.scheduled_at };
    }
  }
  const blocks = db.prepare('SELECT id, start_at, end_at, reason FROM barber_blocks WHERE uid = ? AND barber_id = ?').all(uid, barberId);
  for (const b of blocks) {
    const bStart = parseIsoMs(b.start_at);
    const bEnd = parseIsoMs(b.end_at);
    if (Number.isFinite(bStart) && Number.isFinite(bEnd) && startMs < bEnd && bStart < endMs) {
      return { conflict: true, type: 'block', id: b.id, reason: b.reason };
    }
  }
  return { conflict: false };
}

const DEFAULT_AMENITIES = Object.freeze([
  { key: 'wifi', label: 'Wi-Fi', icon: 'wifi', enabled: true },
  { key: 'ac', label: 'Clima', icon: 'ac', enabled: true },
  { key: 'cafe', label: 'Café', icon: 'cafe', enabled: true },
  { key: 'tv', label: 'TV', icon: 'tv', enabled: true },
  { key: 'parking', label: 'Vagas', icon: 'parking', enabled: false },
  { key: 'drinks', label: 'Bebidas', icon: 'drinks', enabled: false },
  { key: 'frigobar', label: 'Frigobar', icon: 'frigobar', enabled: false },
  { key: 'games', label: 'Sinuca', icon: 'games', enabled: false },
  { key: 'access_wheel', label: 'Acessível', icon: 'access_wheel', enabled: false },
  { key: 'access_visual', label: 'Braille/Visual', icon: 'access_visual', enabled: false },
  { key: 'access_audio', label: 'Auditiva', icon: 'access_audio', enabled: false }
]);

const STARTER_GALLERY = Object.freeze([
  // Degradê (3 modelos)
  { id: 'corte-degrade', label: 'Degradê Navalhado (Skin Fade)', category: 'Cortes', url: '/gallery/corte-degrade.jpg' },
  { id: 'corte-degrade-2', label: 'Degradê Mid / Taper Fade', category: 'Cortes', url: '/gallery/corte-degrade-2.jpg' },
  { id: 'corte-degrade-3', label: 'Degradê Low Fade Texturizado', category: 'Cortes', url: '/gallery/corte-degrade-3.jpg' },
  // Social / Tesoura (3 modelos)
  { id: 'corte-social', label: 'Corte Social Clássico', category: 'Cortes', url: '/gallery/corte-social.jpg' },
  { id: 'corte-social-2', label: 'Social Executivo / Pompadour', category: 'Cortes', url: '/gallery/corte-social-2.jpg' },
  { id: 'corte-social-3', label: 'Corte Tesoura Texturizado', category: 'Cortes', url: '/gallery/corte-social-3.jpg' },
  // Combo Corte + Barba (modelos distintos)
  { id: 'combo-corte-barba', label: 'Combo Degradê + Barba', category: 'Combos', url: '/gallery/combo-corte-barba.jpg' },
  { id: 'combo-corte-barba-3', label: 'Combo Social + Barba Serradinha', category: 'Combos', url: '/gallery/combo-corte-barba-3.jpg' },
  // Barba (3 modelos)
  { id: 'barba-completa', label: 'Barba Completa / Terapia', category: 'Barba', url: '/gallery/barba-completa.jpg' },
  { id: 'barba-completa-2', label: 'Barba Lenhador / Modelada', category: 'Barba', url: '/gallery/barba-completa-2.jpg' },
  { id: 'barba-completa-3', label: 'Barba Curta / Serradinha', category: 'Barba', url: '/gallery/barba-completa-3.jpg' },
  // Sobrancelha & Acabamento (3 modelos)
  { id: 'sobrancelha-pezinho', label: 'Sobrancelha & Acabamento', category: 'Acabamento', url: '/gallery/sobrancelha-pezinho.jpg' },
  { id: 'sobrancelha-pezinho-2', label: 'Sobrancelha na Navalha', category: 'Acabamento', url: '/gallery/sobrancelha-pezinho-2.jpg' },
  { id: 'sobrancelha-pezinho-3', label: 'Pezinho / Contorno Navalhado', category: 'Acabamento', url: '/gallery/sobrancelha-pezinho-3.jpg' },
  // Platinado / Luzes / Hidratação (3 modelos)
  { id: 'platinado-luzes', label: 'Platinado / Nevou', category: 'Química', url: '/gallery/platinado-luzes.jpg' },
  { id: 'platinado-luzes-2', label: 'Luzes / Reflexo Alinhado', category: 'Química', url: '/gallery/platinado-luzes-2.jpg' },
  { id: 'platinado-luzes-3', label: 'Hidratação & Selagem Capilar', category: 'Química', url: '/gallery/platinado-luzes-3.jpg' },
  // Produtos (3 modelos)
  { id: 'produtos-barbearia', label: 'Kit Produtos Barbearia', category: 'Produtos', url: '/gallery/produtos-barbearia.jpg' },
  { id: 'produtos-barbearia-2', label: 'Pomada Modeladora Matte', category: 'Produtos', url: '/gallery/produtos-barbearia-2.jpg' },
  { id: 'produtos-barbearia-3', label: 'Óleo & Balm para Barba', category: 'Produtos', url: '/gallery/produtos-barbearia-3.jpg' }
]);

function autoMatchServicePhoto(name) {
  const n = String(name || '').toLowerCase();
  if (/combo|corte.*barba|barba.*corte/.test(n)) return '/gallery/combo-corte-barba.jpg';
  if (/barba|bigode/.test(n)) return '/gallery/barba-completa.jpg';
  if (/sobrancelha|pezinho|acabamento/.test(n)) return '/gallery/sobrancelha-pezinho.jpg';
  if (/platinado|luzes|nevou|pigmenta|hidrata|limpeza/.test(n)) return '/gallery/platinado-luzes.jpg';
  if (/social|tesoura/.test(n)) return '/gallery/corte-social.jpg';
  if (/pomada|oleo|óleo|balm|produto/.test(n)) return '/gallery/produtos-barbearia.jpg';
  return '/gallery/corte-degrade.jpg';
}

function slugifyShop(name, uid) {
  const base = String(name || 'barbearia')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'barbearia';
  return `${base}-${uid}`;
}

function normalizeAmenities(rawJson) {
  let parsed = [];
  try { parsed = JSON.parse(rawJson || '[]'); } catch {}
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return DEFAULT_AMENITIES.map((a) => ({ ...a }));
  }
  return parsed.slice(0, 24).map((a) => ({
    key: cleanStr(a.key || a.label || 'custom', 32),
    label: cleanStr(a.label || 'Item', 28),
    icon: cleanStr(a.icon || 'star', 24),
    enabled: Boolean(a.enabled),
    custom: Boolean(a.custom)
  }));
}

ensureColumn('clients', 'access_code', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clients', 'access_sent_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('client_accounts', 'reset_attempts', 'INTEGER NOT NULL DEFAULT 0'); // also above, but a new database only has the table from here on
ensureColumn('client_accounts', 'avatar', "TEXT NOT NULL DEFAULT ''");
ensureColumn('client_accounts', 'email_proved', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('client_accounts', 'verify_code_hash', "TEXT NOT NULL DEFAULT ''");
ensureColumn('client_accounts', 'verify_sent_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('client_accounts', 'verify_attempts', 'INTEGER NOT NULL DEFAULT 0');
// --- Trusted devices: the access code is asked only on a device that never entered this account before. ---
const isHttpsReq = (req) => req.headers['x-forwarded-proto'] === 'https';
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const canSendCodes = () => mailReady() || Boolean(RESEND_API_KEY);
function trustDevice(uid, req) {
  const known = parseCookies(req).ub_device;
  if (known && db.prepare('SELECT 1 FROM trusted_devices WHERE token_hash = ? AND uid = ?').get(sha256(known), uid)) return [];
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO trusted_devices (token_hash, uid, created_at) VALUES (?, ?, ?)').run(sha256(token), uid, nowIso());
  return [`ub_device=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${365 * 24 * 3600}${isHttpsReq(req) ? '; Secure' : ''}`];
}
function isTrustedDevice(uid, req) {
  const token = parseCookies(req).ub_device;
  return Boolean(token && db.prepare('SELECT 1 FROM trusted_devices WHERE token_hash = ? AND uid = ?').get(sha256(token), uid));
}
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_WAIT_MS = 60 * 1000;
const codeWaitLeft = (sentAt) => Math.ceil((new Date(sentAt || 0).getTime() + CODE_WAIT_MS - Date.now()) / 1000);

// --- Personal access of each client, valid only for the shop that sent it. ---
const ACCESS_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function clientAccessCode(uid, clientId, renew = false) {
  const row = db.prepare('SELECT access_code FROM clients WHERE id = ? AND uid = ?').get(clientId, uid);
  if (!row) return '';
  if (row.access_code && !renew) return row.access_code;
  let code;
  do { code = Array.from({ length: 8 }, () => ACCESS_LETTERS[crypto.randomInt(ACCESS_LETTERS.length)]).join(''); } while (db.prepare('SELECT 1 FROM clients WHERE access_code = ?').get(code));
  db.prepare('UPDATE clients SET access_code = ? WHERE id = ? AND uid = ?').run(code, clientId, uid);
  return code;
}
function getShopClient(req, uid) {
  const token = parseCookies(req).ub_shop_client;
  if (!token) return null;
  return db.prepare(`SELECT c.* FROM client_access_sessions s JOIN clients c ON c.id = s.client_id AND c.uid = s.uid
    WHERE s.token_hash = ? AND s.uid = ? AND s.expires_at > ? AND c.access_code = s.code`).get(sha256(token), uid, Date.now()) || null;
}
const publicClient = (acc) => ({ id: acc.id, email: acc.email, name: acc.name, phone: acc.phone, phone2: acc.phone2, birthday: acc.birthday, avatar: acc.avatar || '', is_google: Boolean(acc.google_sub) });

function createClientSession(accountId, req) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO client_sessions (token, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(token, accountId, now + 30 * 24 * 60 * 60 * 1000, nowIso());
  const isHttps = req && (req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted);
  return `ub_client_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${isHttps ? '; Secure' : ''}`;
}

function getClientSessionAccount(req) {
  const token = parseCookies(req).ub_client_session;
  if (!token) return null;
  const row = db.prepare(`
    SELECT a.* FROM client_sessions s
    JOIN client_accounts a ON a.id = s.account_id
    WHERE s.token = ? AND s.expires_at > ?
  `).get(token, Date.now());
  return row || null;
}

// A visitor may only touch a booking made from the same account, or from the device that holds its key.
function safeClientReturn(value) {
  const v = String(value || '').slice(0, 200);
  return /^\/(?:buscar|agendar(?:\/[A-Za-z0-9_-]+|\.html)?)(\?[A-Za-z0-9_=&%.-]*)?$/.test(v) ? v : '';
}
function hashBookingKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}
function clientOwnsBooking(req, body, appt) {
  const acc = getClientSessionAccount(req);
  if (acc && Number(appt.client_account_id) === Number(acc.id)) return true;
  const shopClient = getShopClient(req, appt.uid);
  if (shopClient && Number(appt.client_id) === Number(shopClient.id)) return true;
  const key = String(body?.booking_key || '');
  return Boolean(key && appt.client_key_hash && hashBookingKey(key) === appt.client_key_hash);
}
const NOT_YOUR_BOOKING = 'Este agendamento não foi feito por esta conta ou por este aparelho. Fale com a barbearia.';

function ensureDemoPublicShopIfEmpty() {
  const anyShop = db.prepare('SELECT uid FROM shop_settings LIMIT 1').get();
  if (anyShop) return;
  const ts = nowIso();
  const uInfo = db.prepare(
    `INSERT INTO users (email, name, shop_name, password_hash, plan, created_at)
     VALUES ('demo@ultrabarber.app', 'Barbeiro Master', 'UltraBarber Studio', ?, 'pro', ?)`
  ).run(hashSecret(crypto.randomBytes(16).toString('hex')), ts);
  const uid = Number(uInfo.lastInsertRowid);
  ensureLicenseRow(uid, 'pro');
  seedStarterData(uid, 'Barbeiro Master', 'UltraBarber Studio', true);
}

function resolvePublicShop(parsedUrl) {
  const slug = cleanStr(parsedUrl.searchParams.get('slug') || parsedUrl.searchParams.get('s') || '', 80).toLowerCase();
  const uidParam = toInt(parsedUrl.searchParams.get('uid') || parsedUrl.searchParams.get('u'), 0);
  let settings = null;
  if (uidParam > 0) {
    settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uidParam);
  } else if (slug) {
    settings = db.prepare('SELECT * FROM shop_settings WHERE lower(public_slug) = ?').get(slug);
    if (!settings) {
      const m = slug.match(/-(\d+)$/);
      if (m) settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(Number(m[1]));
    }
  } else {
    ensureDemoPublicShopIfEmpty();
    settings = db.prepare('SELECT * FROM shop_settings ORDER BY uid ASC LIMIT 1').get();
  }
  if (!settings) return null;
  if (!settings.public_slug) {
    const genSlug = slugifyShop(settings.shop_name, settings.uid);
    db.prepare('UPDATE shop_settings SET public_slug = ? WHERE uid = ?').run(genSlug, settings.uid);
    settings.public_slug = genSlug;
  }
  return settings;
}

function computeAvailableSlots(uid, dateStr, barberId, durationMin) {
  const { minAdvanceMin, todayStr, maxDateStr } = getBookingWindowConfig(uid);
  if (!dateStr || dateStr < todayStr || dateStr > maxDateStr) return [];
  const settings = db.prepare('SELECT open_hour, close_hour FROM shop_settings WHERE uid = ?').get(uid) || {};
  const openParts = String(settings.open_hour || '09:00').split(':').map((x) => toInt(x, 0));
  const closeParts = String(settings.close_hour || '20:00').split(':').map((x) => toInt(x, 0));
  const openMin = (openParts[0] || 9) * 60 + (openParts[1] || 0);
  const closeMin = Math.max(openMin + 60, (closeParts[0] || 20) * 60 + (closeParts[1] || 0));
  const dur = Math.max(10, Math.min(240, toInt(durationMin, 30)));
  const activeBarbers = barberId > 0
    ? db.prepare('SELECT id, name FROM barbers WHERE uid = ? AND id = ? AND active = 1').all(uid, barberId)
    : db.prepare('SELECT id, name FROM barbers WHERE uid = ? AND active = 1 ORDER BY id ASC').all(uid);
  if (!activeBarbers.length) return [];

  const slots = [];
  const nowMs = Date.now();
  const minAllowedMs = nowMs + minAdvanceMin * 60000;
  for (let m = openMin; m + dur <= closeMin; m += 30) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const timeLabel = `${hh}:${mm}`;
    const isoLocal = `${dateStr}T${timeLabel}`;
    const startMs = parseIsoMs(isoLocal);
    if (!Number.isFinite(startMs)) continue;
    if (startMs < minAllowedMs) continue; // block past slots and slots within minimum advance lead time
    const endMs = startMs + dur * 60000;
    const freeBarbers = [];
    for (const b of activeBarbers) {
      const c = hasBarberConflict(uid, b.id, startMs, endMs);
      if (!c.conflict) freeBarbers.push(b);
    }
    slots.push({
      time: timeLabel,
      scheduled_at: isoLocal,
      available: freeBarbers.length > 0,
      barber_id: freeBarbers[0] ? freeBarbers[0].id : null,
      barber_name: freeBarbers[0] ? freeBarbers[0].name : ''
    });
  }
  return slots;
}

function seedStarterData(uid, ownerName, shopName, ownerIsBarber = true) {
  const ts = nowIso();
  const slug = slugifyShop(shopName, uid);
  db.prepare(
    `INSERT OR IGNORE INTO shop_settings (uid, shop_name, pix_merchant_name, pix_city, loyalty_target, theme, open_hour, close_hour, brand_highlight_color, public_slug, amenities_json, show_unavailable_amenities, client_show_prices, client_prepay_enabled, owner_is_barber, updated_at)
     VALUES (?, ?, ?, 'BRASIL', 10, 'barber-gold', '09:00', '20:00', '#d4a64a', ?, ?, 1, 1, 1, ?, ?)`
  ).run(uid, shopName, shopName.slice(0, 25), slug, JSON.stringify(DEFAULT_AMENITIES), ownerIsBarber ? 1 : 0, ts);

  if (ownerIsBarber) {
    const portalToken = crypto.randomBytes(16).toString('hex');
    db.prepare(
      `INSERT INTO barbers (uid, barber_code, name, specialty, commission_pct, pin_hash, portal_token, active, created_at)
       VALUES (?, '01', ?, 'Corte, Degradê & Barba', 50, ?, ?, 1, ?)`
    ).run(uid, ownerName, hashSecret('1234'), portalToken, ts);
  }

  const starterServices = [
    [1, 'Corte Degradê', 4500, 40, '/gallery/corte-degrade.jpg', 'Cortes'],
    [2, 'Barba Completa', 3500, 30, '/gallery/barba-completa.jpg', 'Barba'],
    [3, 'Corte + Barba', 7000, 60, '/gallery/combo-corte-barba.jpg', 'Combos'],
    [4, 'Sobrancelha na Navalha', 1500, 15, '/gallery/sobrancelha-pezinho.jpg', 'Acabamento']
  ];
  const insSvc = db.prepare(
    'INSERT INTO services (uid, code_num, name, price_cents, duration_min, photo_url, category, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)'
  );
  for (const [num, name, price, dur, photo, cat] of starterServices) insSvc.run(uid, num, name, price, dur, photo, cat, ts);
  ensureLicenseRow(uid, 'free');
}

function formatWaLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const br = digits.length <= 11 ? `55${digits}` : digits;
  return `https://wa.me/${br}?text=${encodeURIComponent(text)}`;
}

async function dispatchOptionalWhatsappWebhook(uid, eventType, payload) {
  const s = db.prepare('SELECT whatsapp_webhook_url FROM shop_settings WHERE uid = ?').get(uid);
  if (!s || !s.whatsapp_webhook_url || !isSafePublicHttpsUrl(s.whatsapp_webhook_url)) return;
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 3000);
    await fetch(s.whatsapp_webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'UltraBarber', event: eventType, timestamp: nowIso(), ...payload }),
      signal: ctrl.signal
    });
  } catch {}
}

// --- Static File Server ---
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

function serveStatic(req, res, urlPath) {
  if (urlPath === '/robots.txt') {
    securityHeaders(res, 'text/plain; charset=utf-8');
    res.writeHead(200);
    return res.end('User-agent: *\nAllow: /\n');
  }
  let rel = urlPath === '/' ? '/index.html'
    : urlPath === '/barber' ? '/barber.html'
    : urlPath === '/buscar' ? '/buscar.html'
    : urlPath === '/privacidade' ? '/privacidade.html'
    : urlPath === '/termos' ? '/termos.html'
    : urlPath === '/manifest.json' ? '/manifest.webmanifest'
    : (urlPath === '/agendar' || urlPath.startsWith('/agendar/')) ? '/agendar.html'
    : urlPath;
  if (rel === '/.well-known/assetlinks.json') {
    securityHeaders(res, 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.writeHead(200);
    const fps = String(process.env.TWA_SHA256_FINGERPRINTS || 'CE:CD:CE:25:DC:AE:C5:61:92:60:F4:2D:ED:88:7C:59:86:78:20:31:C3:48:E6:E7:66:02:AD:11:80:5C:FB:13,48:D6:B8:DD:D9:85:2E:5A:B4:E2:26:C4:5E:37:0A:8A:83:A3:7A:FC:DC:7B:BC:1A:E6:B4:7D:2E:B9:EC:43:5D')
      .split(',').map((s) => s.trim()).filter(Boolean);
    return res.end(JSON.stringify([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: process.env.TWA_PACKAGE_NAME || 'br.com.nexus.ultrabarber.twa', sha256_cert_fingerprints: fps }
    }]));
  }
  const safePath = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return sendJson(res, 404, { error: 'NOT_FOUND' });
  }
  const ext = path.extname(fullPath).toLowerCase();
  securityHeaders(res, MIME[ext] || 'application/octet-stream');
  if (rel === '/sw.js' || rel === '/index.html' || rel === '/barber.html' || rel === '/agendar.html' || rel === '/app.js' || rel === '/client-page-editor.js' || rel === '/v34-upgrades.js' || rel === '/barber.js' || rel === '/buscar.html' || rel === '/buscar.js' || rel === '/buscar-lang.js' || rel === '/agendar.js' || rel === '/style.css' || rel === '/agendar.css') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=3600');
  }
  res.writeHead(200);
  fs.createReadStream(fullPath).pipe(res);
}

function getLiveAssetsHash() {
  const files = ['index.html', 'style.css', 'app.js', 'client-page-editor.js', 'v34-upgrades.js', 'barber.html', 'barber.js', 'agendar.html', 'agendar.css', 'agendar.js', 'buscar.html', 'buscar.js', 'buscar-lang.js', 'sw.js'];
  let sig = APP_VERSION;
  for (const f of files) {
    try {
      const st = fs.statSync(path.join(PUBLIC_DIR, f));
      sig += ':' + Math.floor(st.mtimeMs);
    } catch {}
  }
  return crypto.createHash('md5').update(sig).digest('hex').slice(0, 12);
}

// --- HTTP Router ---
async function handleRequest(req, res) {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    if (pathname === '/health' && method === 'GET') {
      const cloud = cloudStore ? await cloudStore.check() : null;
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, cloud && !cloud.ok ? 503 : 200, { ok: !cloud || cloud.ok, app: 'UltraBarber', version: APP_VERSION, mail_ready: mailReady() || Boolean(RESEND_API_KEY), assets_hash: getLiveAssetsHash(), db: UB_CLOUD_VAULT_ENABLED ? 'sqlite-wal+supabase-sa-east-1' : 'sqlite-wal', cloud_vault: Boolean(cloud && cloud.ok), cloud, pix_ready: Boolean(OFFICIAL_NEXUS_PIX.key), owner_desktop_unlock: process.env.ULTRABARBER_OWNER_DESKTOP === '1', timestamp: nowIso() });
    }

    if (pathname === '/api/nexus/heartbeat' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        app: 'UltraBarber',
        version: APP_VERSION,
        cloud_vault: Boolean(cloudStore && cloudStore.status.ok),
        region: 'sa-east-1',
        reconnect_endpoints: ['https://ultrabarber-oficial.vercel.app'],
        timestamp: nowIso()
      });
    }

    // Remote Version Control & Progressive Forced Update Policy (Nexus IA Control Layer)
    if (pathname === '/api/app/version-policy' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        latest_version: APP_VERSION,
        min_supported_version: process.env.UB_MIN_SUPPORTED_VERSION || '2.0.0',
        release_date: process.env.UB_RELEASE_DATE || '2026-12-03',
        grace_days_soft: 30,
        grace_days_hard: 90,
        maintenance_lock: process.env.UB_MAINTENANCE_LOCK === '1',
        maintenance_message: process.env.UB_MAINTENANCE_MSG || 'Atualize o UltraBarber para continuar usando com segurança.',
        play_store_url: 'https://play.google.com/store/apps/details?id=br.com.nexus.ultrabarber.twa',
        web_url: 'https://ultrabarber-oficial.vercel.app'
      });
    }

    // Owner local desktop test mode (ONLY active when ULTRABARBER_OWNER_DESKTOP=1 — disabled in distribution/tests!)
    if (pathname === '/api/auth/owner-desktop' && method === 'POST') {
      if (!PC_DO_CRIADOR) {
        return sendJson(res, 403, { error: 'OWNER_DESKTOP_DISABLED' });
      }
      const email = 'isaias@barbeariaimperio.local';
      let u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      const ts = nowIso();
      if (!u) {
        const pw = hashSecret('OwnerDesktopMaster#2026');
        const info = db.prepare("INSERT INTO users (email, name, shop_name, plan, password_hash, created_at) VALUES (?, 'Isaías', 'Barbearia Império Real', 'pro_master', ?, ?)").run(email, pw, ts);
        const uid = Number(info.lastInsertRowid);
        db.prepare("INSERT OR IGNORE INTO shop_settings (uid, shop_name, brand_highlight_color, theme, updated_at) VALUES (?, 'Barbearia Império Real', '#facc15', 'barber-gold', ?)").run(uid, ts);
        ensureLicenseRow(uid, 'pro_master');
        u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      } else {
        db.prepare("UPDATE users SET plan = 'pro_master', name = 'Isaías' WHERE id = ?").run(u.id);
        db.prepare("UPDATE license_state SET plan = 'pro_master' WHERE uid = ?").run(u.id);
      }
      const token = crypto.randomBytes(32).toString('hex');
      const exp = Date.now() + 30 * 86400000;
      db.prepare('INSERT INTO sessions (token, uid, expires_at) VALUES (?, ?, ?)').run(token, u.id, exp);
      res.setHeader('Set-Cookie', `ub_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
      return sendJson(res, 200, { ok: true, owner_desktop: true, plan: 'pro_master', shop_name: u.shop_name });
    }

    if (pathname === '/api/stripe/webhook' && method === 'POST') {
      if (!STRIPE_WEBHOOK_SECRET) return sendJson(res, 503, { error: 'STRIPE_NOT_CONFIGURED' });
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 1024 * 1024) return sendJson(res, 413, { error: 'BODY_TOO_LARGE' }); chunks.push(c); }
      const raw = Buffer.concat(chunks);
      if (!verifyStripeSignature(raw, req.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET)) return sendJson(res, 400, { error: 'BAD_SIGNATURE' });
      return sendJson(res, 200, { ok: true, result: stripePlans.apply(JSON.parse(raw.toString('utf8'))) });
    }

    if (pathname === '/api/plans' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        trial_days: TRIAL_DAYS,
        promo_label: getSeasonalPromoLabel(),
        plans: PLANS_CATALOG,
        boosters: BOOSTER_PACKAGES,
        support_pix: { merchant_name: OFFICIAL_NEXUS_PIX.merchant_name, merchant_city: OFFICIAL_NEXUS_PIX.merchant_city }
      });
    }

    function detectGeoAndVpn(request) {
      const country = String(request.headers['x-vercel-ip-country'] || request.headers['cf-ipcountry'] || 'BR').trim().toUpperCase().slice(0, 2) || 'BR';
      const tz = String(request.headers['x-client-tz'] || '').trim();
      const CURRENCY_BY_COUNTRY = {
        BR: 'BRL', US: 'USD', CA: 'CAD', GB: 'GBP', MX: 'MXN', AR: 'ARS', CL: 'CLP', CO: 'COP',
        AU: 'AUD', JP: 'JPY', CH: 'CHF',
        PT: 'EUR', ES: 'EUR', FR: 'EUR', DE: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', IE: 'EUR', AT: 'EUR', FI: 'EUR', GR: 'EUR'
      };
      const currency = CURRENCY_BY_COUNTRY[country] || 'USD';
      let vpnSuspected = false;
      let reason = '';
      if (tz && process.env.VERCEL === '1') {
        const isBrazilTz = /^America\/(Sao_Paulo|Fortaleza|Recife|Bahia|Belem|Manaus|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Rio_Branco|Araguaina|Maceio|Santarem|Noronha)/i.test(tz);
        const isEuropeTz = /^Europe\//i.test(tz);
        const isAsiaTz = /^Asia\//i.test(tz);
        const isUsTz = /^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit|Indianapolis)/i.test(tz);
        if (isBrazilTz && country !== 'BR') { vpnSuspected = true; reason = 'TZ_COUNTRY_MISMATCH'; }
        else if (country === 'BR' && (isEuropeTz || isAsiaTz || isUsTz)) { vpnSuspected = true; reason = 'TZ_COUNTRY_MISMATCH'; }
        else if (isEuropeTz && !['PT','ES','FR','DE','IT','NL','BE','IE','AT','FI','GR','GB','CH','PL','SE','NO','DK','CZ','RO','HU','UA','TR','RU'].includes(country)) {
          vpnSuspected = true; reason = 'TZ_COUNTRY_MISMATCH';
        }
      }
      if (request.headers['x-vpn-detected'] === '1') { vpnSuspected = true; reason = 'PROXY_HEADER'; }
      return { country, currency, vpn_suspected: vpnSuspected, reason };
    }

    if (pathname === '/api/geo/billing-status' && method === 'GET') {
      const geo = detectGeoAndVpn(req);
      return sendJson(res, 200, {
        ok: true,
        country: geo.country,
        currency: geo.currency,
        vpn_suspected: geo.vpn_suspected,
        warning_message: geo.vpn_suspected
          ? 'Você está usando VPN, isso não é permitido. Volte ao uso normal da rede para que você possa continuar a utilizar o aplicativo de forma completa e plena.'
          : '',
        checkout_blocked_message: geo.vpn_suspected
          ? 'Desligue o VPN para você conseguir concluir a compra.'
          : ''
      });
    }

    if (pathname === '/api/plans/modular' && method === 'GET') {
      const shops = parsedUrl.searchParams.get('shops') || 2;
      const extraBarbers = parsedUrl.searchParams.get('extra_barbers') || 0;
      return sendJson(res, 200, { ok: true, quote: calculateModularEnterprisePrice({ shopsCount: shops, extraBarbers }) });
    }

    // CSRF protection for mutating API routes
    if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'CSRF_ORIGIN_MISMATCH' });
    }

    // --- Public Support Pix (with local QR SVG!) ---
    if (pathname === '/api/pix/support' && method === 'POST') {
      const body = await readJsonBody(req);
      const amountCents = toInt(body.amount_cents, 0);
      if (amountCents < 0 || amountCents > 10000000) return sendJson(res, 400, { error: 'Valor inválido.' });
      if (!OFFICIAL_NEXUS_PIX.key) return sendJson(res, 503, { error: 'O Pix está indisponível agora. Tente mais tarde.' });
      const label = cleanStr(body.label || 'APOIO', 15).replace(/[^A-Za-z0-9]/g, '') || 'APOIO';
      const txid = `${OFFICIAL_NEXUS_PIX.txid_prefix}${label}`.slice(0, 25);
      const brCode = buildPixBrCode({
        key: OFFICIAL_NEXUS_PIX.key,
        merchantName: OFFICIAL_NEXUS_PIX.merchant_name,
        merchantCity: OFFICIAL_NEXUS_PIX.merchant_city,
        amountCents,
        txid
      });
      return sendJson(res, 200, {
        ok: true, br_code: brCode, qr_svg: generateQrSvg(brCode, 200),
        amount_cents: amountCents, recipient: OFFICIAL_NEXUS_PIX.merchant_name,
        txid
      });
    }

    // Password / Access Code recovery endpoint (REAL email OTP delivery + strict role bridge + staff bell routing)
    if (pathname === '/api/auth/recover' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const rawIdf = cleanStr(body.identifier || '', 120).trim();
      const mode = body.mode === 'code' ? 'code' : 'password';
      const secValue = cleanStr(body.sec_value || '', 120).trim();
      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawIdf);
      const phoneDigits = rawIdf.replace(/\D/g, '');
      const isPhone = !isEmail && /^[\d\s()+-]+$/.test(rawIdf) && phoneDigits.length >= 10 && phoneDigits.length <= 15;
      if (!isEmail && !isPhone) {
        return sendJson(res, 400, {
          error: 'Digite um e-mail válido (ex: nome@gmail.com) ou um telefone completo com DDD/DDI (10 a 15 dígitos). Não digite seu nome.'
        });
      }
      const low = rawIdf.toLowerCase();
      const last9 = phoneDigits.slice(-9);

      // 1. Check Owner (Gerente Principal) FIRST — never looks up clients table!
      // Even if this same email is also subgerente/barbeiro in another barbershop, their Gerente account takes priority here.
      let owner = isEmail
        ? db.prepare('SELECT id, email, name, shop_name, password_hash FROM users WHERE lower(email) = ?').get(low)
        : db.prepare("SELECT u.id, u.email, u.name, u.shop_name, u.password_hash FROM shop_settings s JOIN users u ON u.id = s.uid WHERE replace(replace(replace(replace(s.owner_whatsapp,'(',''),')',''),'-',''),' ','') LIKE ? OR replace(replace(replace(replace(s.phone,'(',''),')',''),'-',''),' ','') LIKE ?").get(`%${last9}`, `%${last9}`);

      if (owner) {
        const shop = db.prepare('SELECT shop_name, shop_access_code FROM shop_settings WHERE uid = ?').get(owner.id);
        const shopLabel = shop?.shop_name || owner.shop_name || 'Sua Barbearia';
        if (mode === 'code') {
          if (!secValue || !verifySecret(secValue, owner.password_hash)) {
            return sendJson(res, 401, { error: 'Para visualizar/recuperar seu Código de Acesso, confirme sua senha atual corretamente.' });
          }
          return sendJson(res, 200, {
            ok: true,
            sent: true,
            needs_code_confirm: false,
            routed_to_bell: false,
            message: `✅ Verificado! Seu Código de Acesso de Gerente (${shopLabel}) é: ${shop?.shop_access_code || 'Não definido'}.`
          });
        }
        // Send REAL verification email (Resend or Supabase Auth OTP) — NEVER fake delivery!
        const delivery = await sendRealRecoveryEmail(owner.email, shopLabel);
        if (!delivery.ok) {
          return sendJson(res, delivery.status || 503, { error: delivery.error });
        }
        const ts = nowIso();
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        db.prepare('DELETE FROM password_reset_tokens WHERE uid = ? AND used_at = \'\'').run(owner.id);
        db.prepare('INSERT INTO password_reset_tokens (uid, email, provider, code_hash, attempts, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, 0, ?, \'\', ?)')
          .run(owner.id, owner.email.toLowerCase(), delivery.provider, delivery.code ? hashSecret(delivery.code) : '', expiresAt, ts);

        // Check if this same Gerente email also holds a staff role in another barbershop (informational bridge)
        const otherStaff = db.prepare(`
          SELECT s.shop_name, p.role FROM partners p
          LEFT JOIN shop_settings s ON s.uid = p.uid
          WHERE lower(p.email) = ? AND p.uid != ? AND p.active = 1
          LIMIT 1
        `).get(owner.email.toLowerCase(), owner.id);
        const extraNote = otherStaff
          ? ` (Obs.: você também possui vínculo como ${otherStaff.role === 'socio_gerente' ? 'Sócio-Gerente' : 'Subgerente/Sócio'} em "${otherStaff.shop_name || 'outra loja'}"; para recuperar aquela senha interna, fale com o gerente de lá.)`
          : '';

        return sendJson(res, 200, {
          ok: true,
          sent: true,
          needs_code_confirm: true,
          routed_to_bell: false,
          recovery_email: owner.email,
          provider: delivery.provider,
          message: `Enviamos um código de verificação para o e-mail de gerente (${owner.email}). Digite o código recebido abaixo para criar sua nova senha.${extraNote}`
        });
      }

      // 2. Check Subgerente / Sócio -> route directly to Owner's notification bell!
      const partner = isEmail
        ? db.prepare('SELECT p.*, s.shop_name FROM partners p LEFT JOIN shop_settings s ON s.uid = p.uid WHERE lower(p.email) = ? ORDER BY p.active DESC, p.id DESC LIMIT 1').get(low)
        : db.prepare("SELECT p.*, s.shop_name FROM partners p LEFT JOIN shop_settings s ON s.uid = p.uid WHERE replace(replace(replace(replace(p.phone,'(',''),')',''),'-',''),' ','') LIKE ? ORDER BY p.active DESC, p.id DESC LIMIT 1").get(`%${last9}`);
      if (partner) {
        if (!partner.active) {
          return sendJson(res, 403, { error: 'Acesso bloqueado pelo gerente principal. Solicite reativação diretamente ao dono da barbearia.' });
        }
        const ts = nowIso();
        db.prepare('UPDATE partners SET pwd_reset_requested_at = ? WHERE id = ?').run(ts, partner.id);
        db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, read_flag, created_at) VALUES (?, 'security', ?, ?, 0, ?)")
          .run(partner.uid, `🔑 Recuperação solicitada: ${partner.name}`, `O subgerente/sócio ${partner.name} (${partner.email}) solicitou recuperação de acesso em ${ts}.`, ts);
        return sendJson(res, 200, {
          ok: true,
          sent: true,
          needs_code_confirm: false,
          routed_to_bell: true,
          message: `🔔 Solicitação enviada! Seu acesso de Subgerente/Sócio na barbearia "${partner.shop_name || 'cadastrada'}" foi encaminhado diretamente para o sininho de notificações do Gerente Principal dentro do aplicativo.`
        });
      }

      // 3. Check Barber -> route directly to Owner's notification bell!
      const barber = isEmail
        ? db.prepare('SELECT b.*, s.shop_name FROM barbers b LEFT JOIN shop_settings s ON s.uid = b.uid WHERE lower(b.email) = ? ORDER BY b.active DESC, b.id DESC LIMIT 1').get(low)
        : db.prepare("SELECT b.*, s.shop_name FROM barbers b LEFT JOIN shop_settings s ON s.uid = b.uid WHERE replace(replace(replace(replace(b.phone,'(',''),')',''),'-',''),' ','') LIKE ? ORDER BY b.active DESC, b.id DESC LIMIT 1").get(`%${last9}`);
      if (barber) {
        const ts = nowIso();
        db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'barber_pwd_reset', ?, ?, ?, 0, ?)")
          .run(barber.uid, `🔑 Barbeiro solicitou recuperação: ${barber.name}`, `O barbeiro ${barber.name} (${barber.barber_code}) solicitou recuperação de acesso em ${ts}.`, barber.id, ts);
        return sendJson(res, 200, {
          ok: true,
          sent: true,
          needs_code_confirm: false,
          routed_to_bell: true,
          message: `🔔 Solicitação enviada! Seu acesso de Barbeiro na barbearia "${barber.shop_name || 'cadastrada'}" foi encaminhado diretamente para o sininho de notificações do Gerente Principal dentro do aplicativo.`
        });
      }

      return sendJson(res, 404, {
        error: 'Esta conta não está cadastrada. Verifique o e-mail ou o número de telefone se está correto e tente novamente.'
      });
    }

    // Confirm 6-digit recovery code and set new password
    if (pathname === '/api/auth/recover/confirm' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).trim().toLowerCase();
      const code = cleanStr(body.code || '', 20).replace(/\s+/g, '');
      const newPassword = String(body.new_password || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { error: 'E-mail de recuperação inválido.' });
      }
      if (!/^\d{6,8}$/.test(code)) {
        return sendJson(res, 400, { error: 'Digite o código numérico (6 a 8 dígitos) recebido no seu e-mail.' });
      }
      if (newPassword.length < 6) {
        return sendJson(res, 400, { error: 'A nova senha deve ter pelo menos 6 caracteres.' });
      }
      const tokenRow = db.prepare("SELECT * FROM password_reset_tokens WHERE lower(email) = ? AND used_at = '' ORDER BY id DESC LIMIT 1").get(email);
      if (!tokenRow) {
        return sendJson(res, 400, { error: 'Nenhuma solicitação de recuperação ativa encontrada para este e-mail. Solicite um novo código.' });
      }
      if (new Date(tokenRow.expires_at).getTime() < Date.now()) {
        return sendJson(res, 400, { error: 'Este código expirou (validade de 15 minutos). Solicite um novo código.' });
      }
      if (Number(tokenRow.attempts || 0) >= 5) {
        return sendJson(res, 429, { error: 'Limite de tentativas excedido para este código. Solicite um novo código.' });
      }
      let verified = false;
      if (tokenRow.provider === 'resend' && tokenRow.code_hash) {
        verified = verifySecret(code, tokenRow.code_hash);
      } else {
        verified = await verifySupabaseEmailOtp(email, code);
      }
      if (!verified) {
        db.prepare('UPDATE password_reset_tokens SET attempts = attempts + 1 WHERE id = ?').run(tokenRow.id);
        return sendJson(res, 401, { error: 'Código incorreto ou expirado. Confira o código no seu e-mail (e na caixa de Spam) e tente novamente.' });
      }
      const ts = nowIso();
      db.prepare('UPDATE users SET password_hash = ?, email_proved = 1, has_password = 1 WHERE id = ?').run(hashSecret(newPassword), tokenRow.uid);
      db.prepare('DELETE FROM trusted_devices WHERE uid = ?').run(tokenRow.uid);
      db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(ts, tokenRow.id);
      db.prepare('DELETE FROM sessions WHERE uid = ? AND partner_id IS NULL').run(tokenRow.uid);
      return sendJson(res, 200, {
        ok: true,
        message: '✅ Senha redefinida com sucesso! Agora você já pode entrar com sua nova senha.'
      }, { 'Set-Cookie': trustDevice(tokenRow.uid, req) });
    }

    // Integrated Customer Support Ticket -> Forwarded directly to Nexus Collab Hub (18765) for immediate AI triage!
    if (pathname === '/api/support/ticket' && method === 'POST') {
      const body = await readJsonBody(req);
      const name = cleanStr(body.name || 'Cliente UltraBarber', 80);
      const contact = cleanStr(body.contact || '', 80);
      const subject = cleanStr(body.subject || 'Dúvida / Suporte', 100);
      const message = cleanStr(body.message || '', 600);
      if (!message || message.length < 4) return sendJson(res, 400, { error: 'Descreva sua dúvida ou solicitação.' });
      const ts = nowIso();
      const ticketCode = 'SUP-' + String(Date.now()).slice(-6);
      let collabForwarded = false;
      let cloudSaved = false;
      try {
        const cloudRes = await callSupabaseRpc('ub_submit_cloud_ticket', {
          p_secret: UB_VAULT_SECRET,
          p_ticket_code: ticketCode,
          p_name: name,
          p_contact: contact,
          p_subject: subject,
          p_message: message,
          p_app_version: APP_VERSION
        });
        cloudSaved = Boolean(cloudRes && cloudRes.ok);
      } catch {}
      try {
        const taskPayload = JSON.stringify({
          title: `[SUPORTE ULTRABARBER] ${subject} — ${name}`,
          description: `Ticket: ${ticketCode} | Contato: ${contact || 'não informado'} | Mensagem: ${message} | Recebido em: ${ts}`,
          priority: 'high'
        });
        const r = await fetch('http://127.0.0.1:18765/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: taskPayload,
          signal: AbortSignal.timeout(2500)
        });
        collabForwarded = r.ok;
      } catch {}
      return sendJson(res, 200, {
        ok: true,
        collab_forwarded: collabForwarded,
        cloud_saved: cloudSaved,
        ticket_id: ticketCode,
        message: (collabForwarded || cloudSaved)
          ? 'Mensagem recebida e sincronizada automaticamente com a Central Nexus IA na nuvem!'
          : 'Mensagem registrada! Nossa equipe entrará em contato em breve.'
      });
    }

    // Support Resolution Feedback -> if unresolved or rating <= 3, fires URGENT alert to Nexus Collab Hub!
    if (pathname === '/api/support/rate' && method === 'POST') {
      const body = await readJsonBody(req);
      const ticketId = cleanStr(body.ticket_id || 'SUP', 40);
      const solved = Boolean(body.solved);
      const rating = Math.min(5, Math.max(1, toInt(body.rating, 5)));
      if (!solved || rating <= 3) {
        try {
          await fetch('http://127.0.0.1:18765/api/tasks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: `[ALERTA URGENTE SUPORTE] ${ticketId} — Nota ${rating}/5 (${solved ? 'Resolvido' : 'NÃO RESOLVIDO'})`,
              description: `Cliente avaliou atendimento ${ticketId} com nota ${rating}/5 e solved=${solved}. Investigar imediatamente.`,
              priority: 'urgent'
            }),
            signal: AbortSignal.timeout(3000)
          });
        } catch {}
      }
      return sendJson(res, 200, { ok: true, ticket_id: ticketId, solved, rating, escalated: (!solved || rating <= 3) });
    }

    if (pathname === '/api/feedback/public' && method === 'GET') {
      const rows = db.prepare('SELECT rating, positives, created_at FROM feedback WHERE rating >= 4 AND length(trim(positives)) > 2 ORDER BY id DESC LIMIT 12').all();
      return sendJson(res, 200, { ok: true, reviews: rows });
    }

    if (pathname === '/api/feedback' && method === 'POST') {
      const user = getSessionUser(req);
      const body = await readJsonBody(req);
      const rating = toInt(body.rating, 0);
      if (rating < 1 || rating > 5) return sendJson(res, 400, { error: 'Nota deve ser entre 1 e 5.' });
      const ts = nowIso();
      const info = db.prepare('INSERT INTO feedback (uid, rating, positives, negatives, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(user ? user.id : null, rating, cleanStr(body.positives, 600), cleanStr(body.negatives, 600), ts);
      return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid), rating, created_at: ts });
    }

    if (pathname === '/api/gallery' && method === 'GET') {
      return sendJson(res, 200, { ok: true, gallery: STARTER_GALLERY });
    }

    // --- PUBLIC CLIENT BOOKING API (/api/public/*) — Zero Download Web Booking ---
    if (pathname === '/api/public/shop' && method === 'GET') {
      const s = resolvePublicShop(parsedUrl);
      if (!s) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      const services = db.prepare('SELECT id, code_num, name, price_cents, duration_min, photo_url, category FROM services WHERE uid = ? AND active = 1 ORDER BY code_num ASC, id ASC').all(s.uid)
        .map((sv) => ({ ...sv, photo_url: sv.photo_url || autoMatchServicePhoto(sv.name) }));
      const barbers = db.prepare('SELECT id, name, specialty, avatar_url FROM barbers WHERE uid = ? AND active = 1 ORDER BY id ASC').all(s.uid);
      const products = db.prepare('SELECT id, name, sku, qty, sale_cents AS sell_price_cents FROM inventory WHERE uid = ? AND qty > 0 ORDER BY id ASC').all(s.uid)
        .map((pr) => ({ ...pr, photo_url: '/gallery/produtos-barbearia.jpg' }));
      const units = db.prepare('SELECT id, unit_code, name, address, phone FROM shop_units WHERE uid = ? AND active = 1 ORDER BY id ASC').all(s.uid);
      const reviewStats = db.prepare('SELECT COUNT(*) AS count, AVG(client_rating) AS average FROM appointments WHERE uid = ? AND client_rating BETWEEN 1 AND 5').get(s.uid);
      const reviewList = db.prepare("SELECT client_label, client_rating, client_review_comment FROM appointments WHERE uid = ? AND client_rating BETWEEN 1 AND 5 AND client_review_comment <> '' ORDER BY client_reviewed_at DESC LIMIT 12").all(s.uid)
        .map((r) => {
          const [first, ...rest] = String(r.client_label || 'Cliente').trim().split(/\s+/);
          return { author: rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first, rating: r.client_rating, text: r.client_review_comment };
        });
      const amenities = normalizeAmenities(s.amenities_json);
      const ownerRow = db.prepare('SELECT plan FROM users WHERE id = ?').get(s.uid) || { plan: 'free' };
      const licRow = ensureLicenseRow(s.uid, ownerRow.plan || 'free');
      const licEval = evaluateLicense(licRow);
      const isPaidOrTrial = PC_DO_CRIADOR || (licEval && licEval.trial_active) || (ownerRow.plan && ownerRow.plan !== 'free');
      const isProPlus = PC_DO_CRIADOR || (licEval && licEval.trial_active) || ['pro', 'master', 'pro_master', 'enterprise', 'empresas'].includes(ownerRow.plan);
      const safeCardUrl = isSafePublicHttpsUrl(s.card_checkout_url || '') ? s.card_checkout_url : '';
      return sendJson(res, 200, {
        ok: true,
        reviews: { count: reviewStats.count, average: Number(reviewStats.average || 0), list: reviewList },
        shop: {
          uid: s.uid,
          public_slug: s.public_slug,
          shop_name: s.shop_name,
          phone: s.phone,
          owner_whatsapp: s.owner_whatsapp || s.phone,
          address: s.address,
          open_hour: s.open_hour || '09:00',
          close_hour: s.close_hour || '20:00',
          logo_data_url: s.logo_data_url || '',
          brand_highlight_color: s.brand_highlight_color || '#10b981',
          accepted_pay_methods: String(s.accepted_pay_methods || 'pix,cartao_debito,cartao_credito,dinheiro').split(',').filter(Boolean),
          pix_ready: Boolean(s.pix_key && s.pix_key.trim()),
          client_show_prices: s.client_show_prices !== 0,
          client_prepay_enabled: isPaidOrTrial && s.client_prepay_enabled !== 0 && Boolean(s.pix_key && s.pix_key.trim()),
          client_prepay_required: isPaidOrTrial && s.client_prepay_required === 1 && Boolean(s.pix_key && s.pix_key.trim()),
          cancel_notice_hours: Math.max(1, Math.min(72, toInt(s.cancel_notice_hours, 5))),
          client_card_enabled: isProPlus && Boolean(safeCardUrl),
          card_gateway_provider: s.card_gateway_provider || 'Operadora',
          card_checkout_url: isProPlus ? safeCardUrl : '',
          client_can_pick_barber: s.client_can_pick_barber !== 0,
          show_unavailable_amenities: s.show_unavailable_amenities !== 0,
          min_advance_min: Math.max(5, Math.min(1440, toInt(s.min_advance_min, 30))),
          max_advance_days: Math.max(1, Math.min(365, toInt(s.max_advance_days, 365))),
          prepay_rule_mode: ['nenhum', 'todos', 'selecionados'].includes(s.prepay_rule_mode) ? s.prepay_rule_mode : (s.client_prepay_required === 1 ? 'todos' : 'nenhum'),
          client_can_cancel: s.client_can_cancel !== 0,
          cancel_deadline_unit: ['minutes', 'hours', 'days'].includes(s.cancel_deadline_unit) ? s.cancel_deadline_unit : 'hours',
          cancel_deadline_value: toInt(s.cancel_deadline_value, Math.max(1, toInt(s.cancel_notice_hours, 2))),
          cancel_fee_enabled: s.cancel_fee_enabled === 1,
          cancel_fee_type: s.cancel_fee_type === 'percent' ? 'percent' : 'fixed',
          cancel_fee_cents: Math.max(0, toInt(s.cancel_fee_cents, 0)),
          cancel_fee_pct: Math.max(0, Math.min(100, toInt(s.cancel_fee_pct, 0))),
          cancel_show_to_client: s.cancel_show_to_client !== 0,
          allow_basic_booking: s.allow_basic_booking !== 0,
          daily_booking_limit: getPlanDailyBookingCap(ownerRow.plan).maxPerDay,
          third_booking_requires_prepay: getPlanDailyBookingCap(ownerRow.plan).thirdRequiresPrepay,
          amenities
        },
        services,
        products,
        barbers,
        units,
        gallery: STARTER_GALLERY
      });
    }

    if (pathname === '/api/health-cloud' && method === 'GET') {
      let dbOk = false;
      try {
        const qc = db.prepare('PRAGMA quick_check').get();
        dbOk = Boolean(qc && (qc.quick_check === 'ok' || Object.values(qc)[0] === 'ok'));
      } catch {}
      let swCache = '';
      try {
        const swTxt = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
        const m = swTxt.match(/CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
        swCache = m ? m[1] : '';
      } catch {}
      return sendJson(res, dbOk ? 200 : 503, {
        ok: dbOk,
        app: 'UltraBarber',
        version: APP_VERSION,
        sw_cache: swCache,
        twa_package: 'br.com.nexus.ultrabarber.twa',
        db_ok: dbOk,
        rbac_enforced: true,
        runtime: process.env.VERCEL ? 'vercel-serverless' : 'local-node',
        ts: nowIso()
      });
    }

    if (pathname === '/api/public/slots' && method === 'GET') {
      const s = resolvePublicShop(parsedUrl);
      if (!s) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      const win = getBookingWindowConfig(s.uid);
      const dateStr = cleanStr(parsedUrl.searchParams.get('date') || win.todayStr, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return sendJson(res, 400, { error: 'Data inválida.' });
      const barberId = toInt(parsedUrl.searchParams.get('barber_id'), 0);
      const durationMin = Math.max(10, Math.min(240, toInt(parsedUrl.searchParams.get('duration_min'), 30)));
      const slots = computeAvailableSlots(s.uid, dateStr, barberId, durationMin);
      const nextDays = [];
      if (!slots.some((sl) => sl.available)) {
        const startSearchDate = dateStr < win.todayStr ? win.todayStr : dateStr;
        const baseD = new Date(`${startSearchDate}T12:00:00`);
        for (let i = 1; i <= 7; i++) {
          const d = new Date(baseD.getTime() + i * 86400000);
          const ds = localDateStr(d);
          const sls = computeAvailableSlots(s.uid, ds, barberId, durationMin);
          if (sls.some((x) => x.available)) nextDays.push({ date: ds, free_count: sls.filter((x) => x.available).length });
        }
      }
      return sendJson(res, 200, {
        ok: true,
        date: dateStr,
        today: win.todayStr,
        min_advance_min: win.minAdvanceMin,
        max_advance_days: win.maxAdvanceDays,
        slots,
        next_available_dates: nextDays
      });
    }

    if (pathname === '/api/public/client/prepay-status' && method === 'GET') {
      const s = resolvePublicShop(parsedUrl);
      if (!s) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      const phone = cleanStr(parsedUrl.searchParams.get('phone') || '', 30);
      const email = cleanStr(parsedUrl.searchParams.get('email') || '', 120).toLowerCase();
      const dateStr = cleanStr(parsedUrl.searchParams.get('date') || localDateStr(), 10);
      const ownerRow = db.prepare('SELECT plan FROM users WHERE id = ?').get(s.uid) || { plan: 'free' };
      const cap = getPlanDailyBookingCap(ownerRow.plan);
      const { exempt, client } = findClientPrepayExemption(s.uid, phone, email);
      const bookingsOnDate = countClientActiveBookingsOnDate(s.uid, dateStr, phone, email);
      const mode = ['nenhum', 'todos', 'selecionados'].includes(s.prepay_rule_mode) ? s.prepay_rule_mode : (s.client_prepay_required === 1 ? 'todos' : 'nenhum');
      const mustPrepayByRule = mode === 'todos' || (mode === 'selecionados' && !exempt);
      const mustPrepayByThird = cap.thirdRequiresPrepay && bookingsOnDate >= 2;
      return sendJson(res, 200, {
        ok: true,
        prepay_rule_mode: mode,
        client_registered: Boolean(client),
        prepay_exempt: exempt,
        must_prepay: mustPrepayByRule || mustPrepayByThird,
        must_prepay_reason: mustPrepayByThird ? 'third_slot_rule' : (mustPrepayByRule ? mode : 'none'),
        bookings_on_date: bookingsOnDate,
        daily_limit: cap.maxPerDay
      });
    }

    if (pathname === '/api/public/book' && method === 'POST') {
      const body = await readJsonBody(req);
      const uid = toInt(body.uid, 0);
      const s = uid > 0 ? db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid) : db.prepare('SELECT * FROM shop_settings ORDER BY uid ASC LIMIT 1').get();
      if (!s) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      const serviceIds = Array.isArray(body.service_ids) && body.service_ids.length
        ? body.service_ids.map((id) => toInt(id, 0)).filter((id) => id > 0)
        : (toInt(body.service_id, 0) > 0 ? [toInt(body.service_id, 0)] : []);
      if (!serviceIds.length) return sendJson(res, 400, { error: 'Selecione pelo menos um serviço.' });

      const clientAcc = getClientSessionAccount(req);
      const shopClient = clientAcc ? null : getShopClient(req, s.uid);
      const known = clientAcc || shopClient;
      const clientName = cleanStr(body.client_name || (known && known.name), 80);
      const clientPhone = cleanStr(body.client_phone || (known && known.phone), 30);
      const clientPhone2 = cleanStr(body.client_phone2 || (known && known.phone2), 30);
      const clientEmail = cleanStr(body.client_email || (known && known.email), 120).toLowerCase();
      const clientBirthday = cleanStr(body.client_birthday || (known && known.birthday), 10);
      const scheduledAt = cleanStr(body.scheduled_at, 25);
      const reqPayMethod = body.prepay_method === 'pix' ? 'pix' : (body.prepay_method === 'cartao' ? 'cartao' : 'na_barbearia');
      const prepayMethod = reqPayMethod === 'pix' && s.pix_key ? 'pix' : (reqPayMethod === 'cartao' && s.card_checkout_url ? 'cartao' : 'na_barbearia');

      if (!clientName || clientPhone.replace(/\D/g, '').length < 8) {
        return sendJson(res, 400, { error: 'Informe seu nome e telefone/WhatsApp válidos para confirmar.' });
      }
      const startMs = parseIsoMs(scheduledAt);
      if (!Number.isFinite(startMs)) return sendJson(res, 400, { error: 'Data/horário inválido.' });
      const win = getBookingWindowConfig(s.uid);
      const schedDate = scheduledAt.slice(0, 10);
      const nowMs = Date.now();
      if (schedDate < win.todayStr || startMs < nowMs) {
        return sendJson(res, 400, { error: 'Não é possível agendar em datas ou horários que já passaram.' });
      }
      if (schedDate > win.maxDateStr) {
        return sendJson(res, 400, { error: `Agendamentos são permitidos com até ${win.maxAdvanceDays} dias de antecedência.` });
      }
      if (startMs < nowMs + win.minAdvanceMin * 60000) {
        return sendJson(res, 400, { error: `Agendamentos online exigem pelo menos ${win.minAdvanceMin} minutos de antecedência para organização do barbeiro.` });
      }

      // Daily booking limit per plan + Prepayment rule enforcement
      const ownerRow = db.prepare('SELECT plan FROM users WHERE id = ?').get(s.uid) || { plan: 'free' };
      const cap = getPlanDailyBookingCap(ownerRow.plan);
      const bookingsTodayCount = countClientActiveBookingsOnDate(s.uid, schedDate, clientPhone, clientEmail);
      if (bookingsTodayCount >= cap.maxPerDay) {
        return sendJson(res, 400, {
          code: 'DAILY_LIMIT_REACHED',
          error: `Limite de ${cap.maxPerDay} agendamento(s) por dia atingido para este telefone/conta.`
        });
      }
      const { exempt } = findClientPrepayExemption(s.uid, clientPhone, clientEmail);
      const prepayMode = ['nenhum', 'todos', 'selecionados'].includes(s.prepay_rule_mode) ? s.prepay_rule_mode : (s.client_prepay_required === 1 ? 'todos' : 'nenhum');
      const mustPrepayByRule = prepayMode === 'todos' || (prepayMode === 'selecionados' && !exempt);
      const mustPrepayByThird = cap.thirdRequiresPrepay && bookingsTodayCount >= 2;
      const hasOnlinePayRail = Boolean((s.pix_key && s.pix_key.trim()) || (s.card_checkout_url && s.card_checkout_url.trim()));
      if ((mustPrepayByRule || mustPrepayByThird) && prepayMethod === 'na_barbearia' && hasOnlinePayRail) {
        const msg = mustPrepayByThird
          ? 'Para o 3º agendamento no mesmo dia, o pagamento antecipado no ato da marcação é obrigatório.'
          : (prepayMode === 'todos'
            ? 'Esta barbearia exige pagamento antecipado no ato da marcação para todos os clientes.'
            : 'Para concluir sua marcação, efetue o pagamento antecipado (apenas clientes autorizados pela barbearia podem pagar na hora).');
        return sendJson(res, 400, { code: 'PREPAY_REQUIRED', error: msg });
      }

      const svcs = serviceIds.map((id) => db.prepare('SELECT * FROM services WHERE id = ? AND uid = ? AND active = 1').get(id, s.uid)).filter(Boolean);
      if (!svcs.length) return sendJson(res, 404, { error: 'Serviço selecionado não encontrado.' });

      const totalDuration = svcs.reduce((acc, sv) => acc + Math.max(5, sv.duration_min), 0);
      const totalPriceCents = svcs.reduce((acc, sv) => acc + sv.price_cents, 0);
      const reqBarberId = toInt(body.barber_id, 0);

      db.exec('BEGIN IMMEDIATE');
      try {
        const candidates = reqBarberId > 0
          ? db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ? AND active = 1').all(reqBarberId, s.uid)
          : db.prepare('SELECT * FROM barbers WHERE uid = ? AND active = 1 ORDER BY id ASC').all(s.uid);
        let chosenBarber = null;
        for (const b of candidates) {
          const c = hasBarberConflict(s.uid, b.id, startMs, startMs + totalDuration * 60000);
          if (!c.conflict) { chosenBarber = b; break; }
        }
        if (!chosenBarber) {
          db.exec('ROLLBACK');
          const dateStr = scheduledAt.slice(0, 10);
          const suggested = computeAvailableSlots(s.uid, dateStr, reqBarberId, totalDuration).filter((sl) => sl.available).slice(0, 8);
          return sendJson(res, 409, {
            code: 'SLOT_TAKEN',
            error: 'Me desculpe, esse horário acabou de ser ocupado por outra pessoa. Escolha outro horário ou outro dia abaixo — seus serviços continuam salvos!',
            suggested_slots: suggested
          });
        }

        // Duplicate-safe client lookup / creation
        const phoneDigits = clientPhone.replace(/\D/g, '');
        let cli = shopClient;
        if (!cli && phoneDigits.length >= 8) {
          const allCli = db.prepare('SELECT * FROM clients WHERE uid = ?').all(s.uid);
          cli = allCli.find((c) => String(c.phone || '').replace(/\D/g, '').endsWith(phoneDigits.slice(-8))) || null;
        }
        if (!cli && clientEmail) {
          cli = db.prepare('SELECT * FROM clients WHERE uid = ? AND lower(email) = ?').get(s.uid, clientEmail) || null;
        }
        const ts = nowIso();
        let clientId;
        if (cli) {
          clientId = cli.id;
          db.prepare('UPDATE clients SET name = COALESCE(NULLIF(name, \'\'), ?), phone2 = COALESCE(NULLIF(phone2, \'\'), ?), email = COALESCE(NULLIF(email, \'\'), ?), birthday = COALESCE(NULLIF(birthday, \'\'), ?) WHERE id = ?')
            .run(clientName, clientPhone2, clientEmail, clientBirthday, cli.id);
        } else {
          const ci = db.prepare('INSERT INTO clients (uid, name, phone, phone2, email, birthday, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)')
            .run(s.uid, clientName, clientPhone, clientPhone2, clientEmail, clientBirthday, 'Agendado via Link Web', ts);
          clientId = Number(ci.lastInsertRowid);
        }

        // Insert appointment (primary service + combo note if multiple)
        const primarySvc = svcs[0];
        const extraNames = svcs.length > 1 ? `Combo: ${svcs.map((x) => x.name).join(' + ')}` : cleanStr(body.notes || '', 180);
        const bookingKey = crypto.randomBytes(24).toString('hex');
        const prepayStatus = prepayMethod === 'pix' ? 'aguardando_pix' : 'na_barbearia';
        const info = db.prepare(
          `INSERT INTO appointments (uid, barber_id, client_id, client_label, client_phone, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, notes, prepay_status, booked_via, client_account_id, client_key_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?, 'web_cliente', ?, ?, ?)`
        ).run(s.uid, chosenBarber.id, clientId, clientName, clientPhone, primarySvc.id, scheduledAt, totalDuration, totalPriceCents, chosenBarber.commission_pct, extraNames, prepayStatus, clientAcc ? clientAcc.id : 0, hashBookingKey(bookingKey), ts);
        const apptId = Number(info.lastInsertRowid);

        // Instant owner bell alert
        db.prepare(
          `INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'booking', ?, ?, ?, 0, ?)`
        ).run(s.uid, `Novo agendamento online: ${clientName}`, `${svcs.map((x) => x.name).join(' + ')} com ${chosenBarber.name} em ${scheduledAt.replace('T', ' às ')} (${prepayMethod === 'pix' ? 'Pix antecipado' : 'Pagar na barbearia'})`, chosenBarber.id, ts);

        db.exec('COMMIT');

        let pixPayload = null;
        if (prepayMethod === 'pix' && s.pix_key) {
          const txid = `UB${apptId}`.slice(0, 25);
          const brCode = buildPixBrCode({
            key: s.pix_key,
            merchantName: s.pix_merchant_name || s.shop_name,
            merchantCity: s.pix_city || 'BRASIL',
            amountCents: totalPriceCents,
            txid
          });
          pixPayload = {
            br_code: brCode,
            qr_svg: generateQrSvg(brCode, 200),
            amount_cents: totalPriceCents,
            recipient: s.pix_merchant_name || s.shop_name,
            txid
          };
        }

        dispatchOptionalWhatsappWebhook(s.uid, 'appointment_created_web', { barber: chosenBarber.name, client: clientName, service: svcs.map((x) => x.name).join(' + '), scheduled_at: scheduledAt });
        return sendJson(res, 201, {
          ok: true,
          booking_key: bookingKey,
          appointment: {
            id: apptId,
            barber_id: chosenBarber.id,
            barber_name: chosenBarber.name,
            services: svcs.map((x) => ({ id: x.id, name: x.name, price_cents: x.price_cents, duration_min: x.duration_min })),
            scheduled_at: scheduledAt,
            duration_min: totalDuration,
            price_cents: totalPriceCents,
            prepay_status: prepayStatus,
            client_name: clientName,
            client_phone: clientPhone
          },
          pix: pixPayload,
          whatsapp_shop_url: formatWaLink(s.owner_whatsapp || s.phone, `Olá ${s.shop_name}! Acabei de agendar ${svcs.map((x) => x.name).join(' + ')} com ${chosenBarber.name} para ${scheduledAt.replace('T', ' às ')}. Meu nome é ${clientName}.`)
        });
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    }

    if (pathname === '/api/public/whatsapp-autoreply' && method === 'POST') {
      const body = await readJsonBody(req);
      const s = resolvePublicShop(parsedUrl) || (body.uid ? db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(toInt(body.uid, 0)) : db.prepare('SELECT * FROM shop_settings ORDER BY uid ASC LIMIT 1').get());
      if (!s) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      const origin = `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || 'ultrabarber-oficial.vercel.app'}`;
      const bookingUrl = `${origin}/agendar/${encodeURIComponent(s.public_slug || slugifyShop(s.shop_name, s.uid))}`;
      const replyText = s.whatsapp_greeting_msg && s.whatsapp_greeting_msg.trim()
        ? s.whatsapp_greeting_msg.replace(/\{\{LINK\}\}/g, bookingUrl).replace(/\{\{BARBEARIA\}\}/g, s.shop_name)
        : `Olá! 👋 Seja muito bem-vindo(a) à *${s.shop_name}*!\nPara fazer seu agendamento em segundos (sem baixar nenhum aplicativo), basta clicar no link abaixo:\n${bookingUrl}`;
      return sendJson(res, 200, { ok: true, shop_name: s.shop_name, booking_url: bookingUrl, reply_text: replyText });
    }

    const pubConfirmPixMatch = pathname.match(/^\/api\/public\/book\/(\d+)\/confirm-pix$/);
    if (pubConfirmPixMatch && method === 'POST') {
      const aid = Number(pubConfirmPixMatch[1]);
      const body = await readJsonBody(req);
      const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(aid);
      if (!appt) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
      if (!clientOwnsBooking(req, body, appt)) return sendJson(res, 403, { error: NOT_YOUR_BOOKING });
      const receipt = cleanStr(body.receipt_code || `PIX-${aid}-${Date.now().toString().slice(-4)}`, 80);
      let receiptImg = '';
      if (typeof body.receipt_img === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.receipt_img) && body.receipt_img.length <= 260000) {
        receiptImg = body.receipt_img;
      }
      db.prepare("UPDATE appointments SET prepay_status = 'pix_informado', prepay_receipt = ?, prepay_receipt_img = ? WHERE id = ?")
        .run(receipt, receiptImg, aid);
      db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'pix_receipt', ?, ?, ?, 0, ?)")
        .run(appt.uid, `📎 Cliente informou Pix (confira no banco): ${appt.client_label}`, `Agendamento #${aid} (${appt.scheduled_at.replace('T', ' às ')}) — Código: ${receipt}${receiptImg ? ' • Imagem do comprovante anexada!' : ''}`, appt.barber_id, nowIso());
      return sendJson(res, 200, { ok: true, id: aid, prepay_status: 'pix_informado', prepay_receipt: receipt, has_receipt_img: Boolean(receiptImg) });
    }

    const pubCancelMatch = pathname.match(/^\/api\/public\/book\/(\d+)\/cancel$/);
    if (pubCancelMatch && method === 'POST') {
      const aid = Number(pubCancelMatch[1]);
      const body = await readJsonBody(req);
      const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(aid);
      if (!appt) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
      if (appt.status === 'concluido') return sendJson(res, 409, { error: 'Este atendimento já foi concluído.' });
      if (appt.status === 'cancelado') return sendJson(res, 409, { error: 'Este agendamento já está cancelado.' });
      const s = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(appt.uid) || {};
      const policy = getCancelPolicy(s);
      if (!policy.canCancel) {
        return sendJson(res, 403, { error: 'Cancelamentos online não estão habilitados por esta barbearia. Entre em contato diretamente com o estabelecimento.' });
      }
      if (!clientOwnsBooking(req, body, appt)) return sendJson(res, 403, { error: NOT_YOUR_BOOKING });
      const startMs = parseIsoMs(appt.scheduled_at);
      const msUntilAppt = Number.isFinite(startMs) ? (startMs - Date.now()) : 0;
      const withinFreeWindow = msUntilAppt >= policy.deadlineMs;
      const feeCents = (!withinFreeWindow && policy.feeEnabled) ? computeCancelFeeCents(policy, appt.price_cents) : 0;
      const wasPaid = appt.prepay_status === 'pago_pix' || appt.prepay_status === 'pix_informado';
      const ts = nowIso();
      const cancelReason = feeCents > 0
        ? `Cancelado pelo cliente fora do prazo (taxa R$ ${(feeCents / 100).toFixed(2).replace('.', ',')})`
        : 'Cancelado pelo cliente (web)';
      db.prepare("UPDATE appointments SET status = 'cancelado', cancel_reason = ?, canceled_at = ? WHERE id = ? AND status != 'concluido'")
        .run(cancelReason, ts, aid);

      let debtRecorded = false;
      if (feeCents > 0 && !wasPaid) {
        db.prepare(
          `INSERT INTO client_cancel_debts (uid, client_id, appointment_id, client_name, client_phone, amount_cents, status, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, ?)`
        ).run(appt.uid, appt.client_id || null, aid, appt.client_label || 'Cliente', appt.client_phone || '', feeCents, cancelReason, ts);
        debtRecorded = true;
        db.prepare(
          `INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'cancel_debt', ?, ?, ?, 0, ?)`
        ).run(appt.uid, `Taxa de cancelamento pendente: ${appt.client_label}`, `Cliente ${appt.client_label} (${appt.client_phone}) cancelou fora do prazo (${policy.deadlineLabel}). Débito vinculado: R$ ${(feeCents / 100).toFixed(2).replace('.', ',')}.`, appt.barber_id, ts);
      }

      const feeBrl = `R$ ${(feeCents / 100).toFixed(2).replace('.', ',')}`;
      let msg = 'Agendamento cancelado gratuitamente com sucesso! O horário foi liberado.';
      if (wasPaid && feeCents > 0) {
        msg = `Agendamento cancelado fora do prazo (${policy.deadlineLabel}). Incide taxa de ${feeBrl}; compareça à barbearia com seu comprovante para conferência e reembolso do saldo restante.`;
      } else if (wasPaid) {
        msg = 'Agendamento cancelado dentro do prazo sem taxa. Por segurança, compareça à barbearia com seus dados e comprovante para conferência e reembolso direto com o responsável.';
      } else if (debtRecorded) {
        msg = `Agendamento cancelado fora do prazo (${policy.deadlineLabel}). Como não houve pagamento antecipado, a taxa de cancelamento de ${feeBrl} ficou vinculada ao seu cadastro (${appt.client_label} / ${appt.client_phone}) como débito pendente na barbearia.`;
      }
      return sendJson(res, 200, {
        ok: true,
        id: aid,
        status: 'cancelado',
        within_free_window: withinFreeWindow,
        cancel_fee_cents: feeCents,
        debt_recorded: debtRecorded,
        refund_notice: wasPaid || debtRecorded,
        message: msg
      });
    }

    // --- PUBLIC CLIENT ACCOUNT AUTH (Optional Google / Email+Password / Password Recovery) ---
    if (pathname === '/api/public/client/me' && method === 'GET') {
      const acc = getClientSessionAccount(req);
      const s = resolvePublicShop(parsedUrl);
      const shopClient = !acc && s ? getShopClient(req, s.uid) : null;
      if (!acc && !shopClient) return sendJson(res, 200, { authenticated: false, account: null, history: [] });
      let history = [];
      if (s) {
        const rows = db.prepare(`
          SELECT a.id, a.service_id, a.barber_id, a.scheduled_at, a.status, a.prepay_status, a.notes, a.price_cents AS paid_cents,
                 a.client_rating, a.client_review_comment, a.client_confirmed_executed, a.client_declined_cancel, a.cancel_requested_at, a.cancel_request_reason,
                 sv.name AS service_name, sv.price_cents AS current_price_cents, sv.duration_min AS current_duration_min, sv.photo_url,
                 b.name AS barber_name
          FROM appointments a
          JOIN services sv ON sv.id = a.service_id
          JOIN barbers b ON b.id = a.barber_id
          WHERE a.uid = ? AND ${acc ? 'a.client_account_id' : 'a.client_id'} = ?
          ORDER BY a.id DESC LIMIT 12
        `).all(s.uid, acc ? acc.id : shopClient.id);
        history = rows.map((r) => ({ ...r, photo_url: r.photo_url || autoMatchServicePhoto(r.service_name) }));
      }
      return sendJson(res, 200, {
        authenticated: true,
        account: acc ? publicClient(acc) : { id: 0, name: shopClient.name, phone: shopClient.phone, phone2: shopClient.phone2 || '', email: shopClient.email || '', birthday: '', avatar: '', is_google: false, shop_only: true },
        history
      });
    }

    if (pathname === '/api/public/client/register' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = await readJsonBody(req);
      const name = cleanStr(body.name, 80);
      const email = cleanStr(body.email, 120).toLowerCase();
      const phone = cleanStr(body.phone, 30);
      const phone2 = cleanStr(body.phone2 || '', 30);
      const birthday = cleanStr(body.birthday || '', 10);
      const password = String(body.password || '');
      if (!name || !email || !email.includes('@') || password.length < 6) {
        return sendJson(res, 400, { error: 'Informe nome, e-mail válido e senha com pelo menos 6 caracteres.' });
      }
      const existing = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
      if (existing && !existing.verify_code_hash) return sendJson(res, 409, { error: 'Este e-mail já tem cadastro. Faça login ou recupere sua senha.' });
      if (canSendCodes()) {
        const left = existing ? codeWaitLeft(existing.verify_sent_at) : 0;
        if (left <= 0) {
          const code = String(crypto.randomInt(100000, 1000000));
          if (!(await sendClientCode(email, name, code))) return sendJson(res, 503, { error: 'Não conseguimos enviar o código agora. Tente de novo em alguns minutos.' });
          if (!existing) db.prepare('INSERT INTO client_accounts (email, name, phone, phone2, birthday, password_hash, created_at, verify_code_hash, verify_sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(email, name, phone, phone2, birthday, hashSecret(password), nowIso(), hashSecret(code), nowIso());
          else db.prepare('UPDATE client_accounts SET name = ?, phone = ?, phone2 = ?, birthday = ?, password_hash = ?, verify_code_hash = ?, verify_sent_at = ?, verify_attempts = 0 WHERE id = ?').run(name, phone, phone2, birthday, hashSecret(password), hashSecret(code), nowIso(), existing.id);
        }
        return sendJson(res, 202, { ok: true, needs_code: true, email, wait_seconds: left > 0 ? left : 60 });
      }
      if (existing) return sendJson(res, 503, { error: 'Não conseguimos enviar o código agora. Tente de novo em alguns minutos.' });
      const info = db.prepare('INSERT INTO client_accounts (email, name, phone, phone2, birthday, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(email, name, phone, phone2, birthday, hashSecret(password), nowIso());
      const acc = db.prepare('SELECT * FROM client_accounts WHERE id = ?').get(Number(info.lastInsertRowid));
      return sendJson(res, 201, { ok: true, account: publicClient(acc) }, { 'Set-Cookie': createClientSession(acc.id, req) });
    }

    if (pathname === '/api/public/client/verify' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const code = cleanStr(body.code, 12).replace(/\D/g, '');
      const password = String(body.password || '');
      const acc = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
      if (!acc || !acc.verify_code_hash) return sendJson(res, 409, { error: 'Este cadastro já foi confirmado ou não existe. Tente entrar.' });
      if (password.length < 6) return sendJson(res, 400, { error: 'Por segurança, faça o cadastro de novo.' });
      if (Date.now() - new Date(acc.verify_sent_at || 0).getTime() > CODE_TTL_MS || acc.verify_attempts >= 5) return sendJson(res, 410, { error: 'O código venceu. Toque em Reenviar código.', expired: true });
      if (!verifySecret(code, acc.verify_code_hash)) {
        db.prepare('UPDATE client_accounts SET verify_attempts = verify_attempts + 1 WHERE id = ?').run(acc.id);
        return sendJson(res, 401, { error: 'Código incorreto. Confira o e-mail mais recente.' });
      }
      db.prepare("UPDATE client_accounts SET verify_code_hash = '', email_proved = 1, password_hash = ? WHERE id = ?").run(hashSecret(password), acc.id);
      return sendJson(res, 200, { ok: true, account: publicClient(acc) }, { 'Set-Cookie': createClientSession(acc.id, req) });
    }

    // Link or code that the shop sent to this client. It opens this shop only.
    if (pathname === '/api/public/client/access' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = await readJsonBody(req);
      const code = cleanStr(body.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const cli = code.length === 8 ? db.prepare('SELECT * FROM clients WHERE access_code = ?').get(code) : null;
      if (!cli) return sendJson(res, 404, { error: 'Código não encontrado. Peça um novo para a barbearia.' });
      const token = crypto.randomBytes(32).toString('hex');
      const ttl = 180 * 24 * 3600;
      db.prepare('DELETE FROM client_access_sessions WHERE expires_at < ?').run(Date.now());
      db.prepare('INSERT INTO client_access_sessions (token_hash, uid, client_id, code, expires_at) VALUES (?, ?, ?, ?, ?)').run(sha256(token), cli.uid, cli.id, code, Date.now() + ttl * 1000);
      const shop = db.prepare('SELECT public_slug FROM shop_settings WHERE uid = ?').get(cli.uid) || {};
      return sendJson(res, 200, { ok: true, name: cli.name, uid: cli.uid, slug: shop.public_slug || '' }, { 'Set-Cookie': `ub_shop_client=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttl}${isHttpsReq(req) ? '; Secure' : ''}` });
    }

    // Every next booking of the signed-in client, in all shops.
    if (pathname === '/api/public/client/bookings' && method === 'GET') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta.' });
      const from = new Date(Date.now() - 27 * 3600 * 1000).toISOString().slice(0, 16);
      const rows = db.prepare(`SELECT a.id, a.scheduled_at, a.duration_min, a.status, a.notes, sv.name AS service_name, b.name AS barber_name, s.shop_name, s.address, s.public_slug, s.uid
        FROM appointments a JOIN services sv ON sv.id = a.service_id JOIN barbers b ON b.id = a.barber_id JOIN shop_settings s ON s.uid = a.uid
        WHERE a.client_account_id = ? AND a.status NOT IN ('cancelado', 'concluido') AND a.scheduled_at >= ? ORDER BY a.scheduled_at ASC LIMIT 20`).all(acc.id, from);
      const past = db.prepare(`SELECT a.id, a.scheduled_at, a.client_rating, sv.name AS service_name, b.name AS barber_name, s.shop_name, s.public_slug, s.uid
        FROM appointments a JOIN services sv ON sv.id = a.service_id JOIN barbers b ON b.id = a.barber_id JOIN shop_settings s ON s.uid = a.uid
        WHERE a.client_account_id = ? AND a.status = 'concluido' ORDER BY a.scheduled_at DESC LIMIT 10`).all(acc.id);
      const favorites = db.prepare('SELECT s.uid, s.shop_name AS name, s.address, s.public_slug AS slug FROM client_favorites f JOIN shop_settings s ON s.uid = f.uid WHERE f.account_id = ? ORDER BY s.shop_name').all(acc.id);
      return sendJson(res, 200, { ok: true, bookings: rows, past, favorites });
    }

    if (pathname === '/api/public/client/favorite' && method === 'POST') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta.' });
      const body = await readJsonBody(req);
      const shopUid = toInt(body.uid, 0);
      if (!db.prepare('SELECT 1 FROM shop_settings WHERE uid = ?').get(shopUid)) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      if (body.on === false) db.prepare('DELETE FROM client_favorites WHERE account_id = ? AND uid = ?').run(acc.id, shopUid);
      else db.prepare('INSERT OR IGNORE INTO client_favorites (account_id, uid) VALUES (?, ?)').run(acc.id, shopUid);
      return sendJson(res, 200, { ok: true });
    }

    // The client erases the own account; the shops keep only their booking records.
    if (pathname === '/api/public/client/delete-account' && method === 'POST') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta.' });
      if (!checkAuthRateLimit(`apagar:${acc.id}`)) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = await readJsonBody(req);
      if (acc.password_hash ? !verifySecret(String(body.password || ''), acc.password_hash) : body.confirm !== 'APAGAR') return sendJson(res, 401, { error: acc.password_hash ? 'Senha incorreta.' : 'Escreva APAGAR para confirmar.' });
      db.prepare('UPDATE appointments SET client_account_id = NULL WHERE client_account_id = ?').run(acc.id);
      for (const sql of ['DELETE FROM client_favorites WHERE account_id = ?', 'DELETE FROM place_reports WHERE account_id = ?', "DELETE FROM community_places WHERE added_by = ? AND confirmed_at = ''", 'DELETE FROM client_sessions WHERE account_id = ?', 'DELETE FROM client_accounts WHERE id = ?']) db.prepare(sql).run(acc.id);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'ub_client_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }

    // A client (or the shop itself) adds a barbershop that is not in the system yet.
    if (pathname === '/api/public/places' && method === 'POST') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta.' });
      const body = await readJsonBody(req);
      const name = cleanStr(body.name, 80).trim(); const address = cleanStr(body.address, 160).trim();
      const digits = String(body.phone || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
      if (name.length < 3 || address.length < 8) return sendJson(res, 400, { error: 'Escreva o nome e o endereço completo, com a cidade.' });
      if (!/^[1-9]{2}\d{8,9}$/.test(digits)) return sendJson(res, 400, { error: 'Confira o telefone. Coloque o DDD.' });
      const photo = String(body.photo || '');
      if (photo && (photo.length > 90000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo))) return sendJson(res, 400, { error: 'Foto grande demais ou em formato inválido.' });
      const sameShop = db.prepare('SELECT shop_name, public_slug, phone, owner_whatsapp FROM shop_settings').all().find((x) => [x.phone, x.owner_whatsapp].some((p) => String(p || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '') === digits));
      if (sameShop) return sendJson(res, 409, { error: `Essa barbearia já está no UltraBarber: ${sameShop.shop_name}.`, slug: sameShop.public_slug });
      if (db.prepare('SELECT 1 FROM community_places WHERE phone = ?').get(digits)) return sendJson(res, 409, { error: 'Essa barbearia já foi adicionada.' });
      if (db.prepare('SELECT COUNT(*) AS c FROM community_places WHERE added_by = ? AND created_at >= ?').get(acc.id, new Date(Date.now() - 86400000).toISOString()).c >= 3) return sendJson(res, 429, { error: 'Você já adicionou 3 hoje. Continue amanhã.' });
      let lat = Number(body.lat); let lng = Number(body.lng);
      if (!finder.validPoint(lat, lng)) { lat = null; lng = null; try { const p = await finder.locate(address); if (p) { lat = p.lat; lng = p.lng; } } catch {} }
      if (lat === null) return sendJson(res, 400, { error: 'Não achamos esse endereço no mapa. Confira a rua e a cidade, ou use o botão "Estou aqui".' });
      const token = crypto.randomBytes(18).toString('hex');
      const id = Number(db.prepare('INSERT INTO community_places (name, phone, address, lat, lng, photo, added_by, created_at, claim_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(name, digits, address, lat, lng, photo, acc.id, nowIso(), token).lastInsertRowid);
      return sendJson(res, 201, { ok: true, id, token, whatsapp: finder.mobileBr(digits) });
    }

    // Confirmation by the shop: the link that arrived on its WhatsApp plus a code sent to its e-mail.
    if (pathname === '/api/public/places/claim' && (method === 'GET' || method === 'POST')) {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = method === 'POST' ? await readJsonBody(req) : { token: parsedUrl.searchParams.get('token') };
      const token = cleanStr(body.token, 60);
      const place = /^[a-f0-9]{36}$/.test(token) ? db.prepare('SELECT * FROM community_places WHERE claim_token = ?').get(token) : null;
      if (!place) return sendJson(res, 404, { error: 'Este link não vale mais.' });
      if (place.confirmed_at) return sendJson(res, method === 'GET' ? 200 : 409, { ok: true, confirmed: true, name: place.name, error: 'Esta barbearia já foi confirmada.' });
      if (method === 'GET') return sendJson(res, 200, { ok: true, confirmed: false, name: place.name, phone: place.phone, address: place.address });
      if (!body.code) {
        const email = cleanStr(body.email, 120).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return sendJson(res, 400, { error: 'Confira o e-mail. Ele parece incompleto.' });
        const left = codeWaitLeft(place.code_sent_at);
        if (left > 0) return sendJson(res, 429, { error: `Já enviamos. Aguarde ${left} segundos para pedir de novo.` });
        const code = String(crypto.randomInt(100000, 1000000));
        if (!canSendCodes() || !(await sendClientCode(email, place.name, code))) return sendJson(res, 503, { error: 'Não conseguimos enviar o código agora. Tente mais tarde.' });
        db.prepare('UPDATE community_places SET claim_email = ?, code_hash = ?, code_sent_at = ?, code_attempts = 0 WHERE id = ?').run(email, hashSecret(code), nowIso(), place.id);
        return sendJson(res, 200, { ok: true, sent: true });
      }
      if (!place.code_hash || place.code_attempts >= 5 || Date.now() - new Date(place.code_sent_at || 0).getTime() > CODE_TTL_MS) return sendJson(res, 410, { error: 'O código venceu. Peça outro.' });
      if (!verifySecret(String(body.code).replace(/\D/g, ''), place.code_hash)) {
        db.prepare('UPDATE community_places SET code_attempts = code_attempts + 1 WHERE id = ?').run(place.id);
        return sendJson(res, 401, { error: 'Código incorreto. Confira o e-mail mais recente.' });
      }
      const name = cleanStr(body.name, 80).trim() || place.name; const address = cleanStr(body.address, 160).trim() || place.address;
      db.prepare("UPDATE community_places SET confirmed_at = ?, code_hash = '', name = ?, address = ? WHERE id = ?").run(nowIso(), name, address, place.id);
      return sendJson(res, 200, { ok: true, confirmed: true, email: place.claim_email });
    }

    if (pathname === '/api/public/places/report' && method === 'POST') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta.' });
      const body = await readJsonBody(req);
      const id = toInt(body.id, 0);
      if (!db.prepare('SELECT 1 FROM community_places WHERE id = ?').get(id)) return sendJson(res, 404, { error: 'Barbearia não encontrada.' });
      db.prepare('INSERT OR REPLACE INTO place_reports (place_id, account_id, reason, created_at) VALUES (?, ?, ?, ?)').run(id, acc.id, cleanStr(body.reason, 200), nowIso());
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/public/finder' && method === 'GET') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta para procurar.' });
      if (!checkAuthRateLimit(`busca:${acc.id}`)) return sendJson(res, 429, { error: 'Muitas buscas seguidas. Aguarde um instante.' });
      const num = (k) => { const v = parsedUrl.searchParams.get(k); return v === null || v === '' ? NaN : Number(v); };
      let lat = num('lat'); let lng = num('lng');
      const q = cleanStr(parsedUrl.searchParams.get('q') || '', 80).trim();
      const place = cleanStr(parsedUrl.searchParams.get('place') || '', 120).trim();
      let mapOk = true;
      if (!finder.validPoint(lat, lng) && place) {
        try { const p = await finder.locate(place); if (p) { lat = p.lat; lng = p.lng; } else return sendJson(res, 404, { error: 'Não achamos esse lugar. Escreva a cidade e o estado.' }); } catch { mapOk = false; }
      }
      const here = finder.validPoint(lat, lng);
      const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const listed = db.prepare(`SELECT s.uid, s.shop_name, s.address, s.public_slug, s.open_hour, s.close_hour, s.logo_data_url, s.lat, s.lng, s.geo_source,
          (SELECT COUNT(*) FROM appointments a WHERE a.uid = s.uid AND a.client_rating BETWEEN 1 AND 5) AS reviews,
          (SELECT AVG(client_rating) FROM appointments a WHERE a.uid = s.uid AND a.client_rating BETWEEN 1 AND 5) AS rating
        FROM shop_settings s JOIN users u ON u.id = s.uid
        WHERE s.in_directory = 1 AND u.onboarding_completed = 1 AND u.email_verified = 1 AND u.deletion_scheduled_at = '' AND s.address <> ''`).all();
      const missing = listed.find((x) => x.geo_source !== 'aparelho' && x.geo_source !== x.address);
      if (missing) {
        try {
          const p = await finder.locate(missing.address);
          missing.lat = p ? p.lat : null; missing.lng = p ? p.lng : null;
          db.prepare('UPDATE shop_settings SET lat = ?, lng = ?, geo_source = ? WHERE uid = ?').run(missing.lat, missing.lng, missing.address, missing.uid);
        } catch {}
      }
      const shops = listed.map((x) => ({
        uid: x.uid, name: x.shop_name, address: x.address, slug: x.public_slug, hours: `${x.open_hour} – ${x.close_hour}`, logo: x.logo_data_url || '', reviews: x.reviews, rating: Number(x.rating || 0),
        km: here && x.lat !== null && x.lng !== null ? finder.distanceKm(lat, lng, x.lat, x.lng) : null
      })).filter((x) => (q ? norm(`${x.name} ${x.address}`).includes(norm(q)) : !here || x.km === null || x.km <= 60))
        .sort((x, y) => (x.km ?? 9999) - (y.km ?? 9999)).slice(0, 40);
      let others = [];
      if (here) {
        try {
          const own = new Set(shops.map((x) => norm(x.name)));
          others = (await finder.placesNear(lat, lng)).filter((p) => !own.has(norm(p.name)) && (!q || norm(`${p.name} ${p.address}`).includes(norm(q)))).slice(0, 30);
        } catch { mapOk = false; }
      }
      // Places added by people. Three different reports hide one; the photo waits for the confirmation by the shop.
      const added = db.prepare('SELECT * FROM community_places p WHERE (SELECT COUNT(*) FROM place_reports r WHERE r.place_id = p.id) < 3').all()
        .map((p) => ({ id: p.id, name: p.name, address: p.address, phone: p.phone, whatsapp: finder.mobileBr(p.phone), km: here ? finder.distanceKm(lat, lng, p.lat, p.lng) : null, added: true, confirmed: Boolean(p.confirmed_at), photo: p.confirmed_at || p.added_by === acc.id ? p.photo : '', token: !p.confirmed_at && p.added_by === acc.id ? p.claim_token : undefined }))
        .filter((p) => (q ? norm(`${p.name} ${p.address}`).includes(norm(q)) : here && p.km <= 60));
      others = [...added.sort((x, y) => Number(y.confirmed) - Number(x.confirmed) || x.km - y.km), ...others.filter((o) => !added.some((p) => norm(p.name) === norm(o.name)))].slice(0, 40);
      const favs = new Set(db.prepare('SELECT uid FROM client_favorites WHERE account_id = ?').all(acc.id).map((x) => x.uid));
      shops.forEach((x) => { x.favorite = favs.has(x.uid); });
      return sendJson(res, 200, { ok: true, located: here, lat: here ? lat : null, lng: here ? lng : null, map_ok: mapOk, shops, others });
    }

    if (pathname === '/api/public/client/login' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde um instante.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const password = String(body.password || '');
      const acc = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
      if (!acc || !acc.password_hash || !verifySecret(password, acc.password_hash)) {
        return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
      }
      if (acc.verify_code_hash) return sendJson(res, 403, { error: 'Falta confirmar seu e-mail. Digite o código que enviamos.', needs_code: true, email });
      return sendJson(res, 200, { ok: true, account: publicClient(acc) }, { 'Set-Cookie': createClientSession(acc.id, req) });
    }

    // Bookings made on this device before signing in are attached to the account (proved by each booking's key).
    if (pathname === '/api/public/client/claim' && method === 'POST') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Entre na sua conta primeiro.' });
      const body = await readJsonBody(req);
      let claimed = 0;
      for (const item of (Array.isArray(body.bookings) ? body.bookings : []).slice(0, 20)) {
        if (!item || !item.key) continue;
        claimed += Number(db.prepare('UPDATE appointments SET client_account_id = ? WHERE id = ? AND client_account_id = 0 AND client_key_hash = ?')
          .run(acc.id, toInt(item.id, 0), hashBookingKey(item.key)).changes);
      }
      return sendJson(res, 200, { ok: true, claimed });
    }

    if (pathname === '/api/public/client/profile' && method === 'PUT') {
      const acc = getClientSessionAccount(req);
      if (!acc) return sendJson(res, 401, { error: 'Faça login para editar seu perfil.' });
      const body = await readJsonBody(req);
      const name = cleanStr(body.name || acc.name, 80);
      const phone = cleanStr(body.phone ?? acc.phone, 30);
      const phone2 = cleanStr(body.phone2 ?? acc.phone2, 30);
      const birthday = cleanStr(body.birthday ?? acc.birthday, 10);
      const avatar = body.avatar === undefined ? (acc.avatar || '') : String(body.avatar || '');
      if (avatar && (avatar.length > 24000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar))) return sendJson(res, 400, { error: 'Foto grande demais ou em formato inválido.' });
      db.prepare('UPDATE client_accounts SET name = ?, phone = ?, phone2 = ?, birthday = ?, avatar = ? WHERE id = ?').run(name, phone, phone2, birthday, avatar, acc.id);
      return sendJson(res, 200, { ok: true, account: publicClient({ ...acc, name, phone, phone2, birthday, avatar }) });
    }

    if (pathname === '/api/public/client/recover/request' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Aguarde um instante antes de solicitar novamente.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const acc = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
      if (!acc) return sendJson(res, 404, { error: 'Nenhuma conta encontrada com esse e-mail.' });
      const delivery = await sendRealRecoveryEmail(email, 'UltraBarber');
      if (!delivery.ok) return sendJson(res, delivery.status || 503, { error: delivery.error });
      db.prepare('UPDATE client_accounts SET reset_code_hash = ?, reset_expires_at = ?, reset_attempts = 0 WHERE id = ?')
        .run(delivery.code ? hashSecret(delivery.code) : 'cloud_otp', Date.now() + 15 * 60 * 1000, acc.id);
      return sendJson(res, 200, { ok: true, message: `Enviamos um código para ${email}. Ele vale por 15 minutos. Olhe também a pasta de Spam.` });
    }

    if (pathname === '/api/public/client/recover/confirm' && method === 'POST') {
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const code = cleanStr(body.code, 10);
      const newPassword = String(body.new_password || '');
      if (newPassword.length < 6) return sendJson(res, 400, { error: 'A nova senha deve ter pelo menos 6 caracteres.' });
      const acc = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
      const pending = acc && acc.reset_code_hash && acc.reset_expires_at >= Date.now() && acc.reset_attempts < 6;
      const codeOk = pending && (acc.reset_code_hash === 'cloud_otp' ? await verifySupabaseEmailOtp(email, code) : verifySecret(code, acc.reset_code_hash));
      if (!codeOk) {
        if (pending) db.prepare('UPDATE client_accounts SET reset_attempts = reset_attempts + 1 WHERE id = ?').run(acc.id);
        return sendJson(res, 400, { error: 'Código inválido ou expirado.' });
      }
      db.prepare('UPDATE client_accounts SET password_hash = ?, reset_code_hash = \'\', reset_expires_at = 0, verify_code_hash = \'\', email_proved = 1 WHERE id = ?')
        .run(hashSecret(newPassword), acc.id);
      return sendJson(res, 200, { ok: true, message: 'Senha redefinida com sucesso! Você já está conectado.', account: { id: acc.id, email: acc.email, name: acc.name, phone: acc.phone, phone2: acc.phone2, birthday: acc.birthday } }, { 'Set-Cookie': createClientSession(acc.id, req) });
    }

    if (pathname === '/api/public/client/logout' && method === 'POST') {
      const token = parseCookies(req).ub_client_session;
      if (token) db.prepare('DELETE FROM client_sessions WHERE token = ?').run(token);
      const shopToken = parseCookies(req).ub_shop_client;
      if (shopToken) db.prepare('DELETE FROM client_access_sessions WHERE token_hash = ?').run(sha256(shopToken));
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': ['ub_client_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0', 'ub_shop_client=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'] });
    }

    if (pathname === '/api/public/appointment/respond-cancel' && method === 'POST') {
      const body = await readJsonBody(req);
      const apptId = toInt(body.appointment_id, 0);
      const accept = Boolean(body.accept);
      const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(apptId);
      if (!appt) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
      if (!clientOwnsBooking(req, body, appt)) return sendJson(res, 403, { error: NOT_YOUR_BOOKING });
      const shopRow = db.prepare('SELECT owner_whatsapp, phone, shop_name FROM shop_settings WHERE uid = ?').get(appt.uid) || {};
      const shopPhone = shopRow.owner_whatsapp || shopRow.phone || '';
      const wasPrepaid = ['pago_pix', 'pix_informado', 'pago', 'pix'].includes(String(appt.prepay_status || '').toLowerCase());
      const ts = nowIso();
      if (accept) {
        db.prepare("UPDATE appointments SET status = 'cancelado', canceled_at = ?, cancel_reason = 'Cancelado pelo cliente após solicitação da barbearia' WHERE id = ?").run(ts, apptId);
        db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'booking', ?, ?, ?, 0, ?)")
          .run(appt.uid, `✅ Cliente aceitou cancelamento: ${appt.client_label}`, `Horário ${appt.scheduled_at} cancelado sem taxa após solicitação da barbearia.${wasPrepaid ? ' (Pré-pago: providenciar estorno)' : ''}`, appt.barber_id, ts);
        return sendJson(res, 200, {
          ok: true,
          canceled: true,
          was_prepaid: wasPrepaid,
          shop_phone: shopPhone,
          message: wasPrepaid
            ? `Serviço cancelado sem taxa. O dinheiro será estornado pela barbearia — guarde seu comprovante como garantia e entre em contato no número da barbearia: ${shopPhone || 'consulte no rodapé'}.`
            : 'Serviço cancelado com sucesso (sem taxa).'
        });
      }
      db.prepare('UPDATE appointments SET client_declined_cancel = 1 WHERE id = ?').run(apptId);
      db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'booking', ?, ?, ?, 0, ?)")
        .run(appt.uid, `⚠ Cliente manteve a marcação: ${appt.client_label}`, `O cliente optou por NÃO cancelar o horário ${appt.scheduled_at}. Registro salvo.`, appt.barber_id, ts);
      return sendJson(res, 200, {
        ok: true,
        canceled: false,
        message: 'Sua marcação foi mantida conforme sua escolha (ficou registrado que a barbearia solicitou o cancelamento e você optou por manter).'
      });
    }

    if (pathname === '/api/public/appointment/rate' && method === 'POST') {
      const body = await readJsonBody(req);
      const apptId = toInt(body.appointment_id, 0);
      const executed = body.executed === false ? 0 : 1;
      const rating = Math.max(1, Math.min(5, toInt(body.rating, 5)));
      const comment = cleanStr(body.comment || '', 400);
      const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(apptId);
      if (!appt) return sendJson(res, 404, { error: 'Atendimento não encontrado.' });
      if (!clientOwnsBooking(req, body, appt)) return sendJson(res, 403, { error: NOT_YOUR_BOOKING });
      if (appt.status !== 'concluido') return sendJson(res, 409, { error: 'A avaliação abre depois que o atendimento for concluído.' });
      const ts = nowIso();
      db.prepare('UPDATE appointments SET client_confirmed_executed = ?, client_rating = ?, client_review_comment = ?, client_reviewed_at = ? WHERE id = ?')
        .run(executed, rating, comment, ts, apptId);
      db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, 'review', ?, ?, ?, 0, ?)")
        .run(appt.uid, `⭐ Nova avaliação (${rating}★): ${appt.client_label}`, `Executado: ${executed ? 'Sim' : 'Não'}${comment ? ' · Comentário: ' + comment : ''}`, appt.barber_id, ts);
      return sendJson(res, 200, {
        ok: true,
        executed: Boolean(executed),
        rating,
        comment,
        message: '✅ Avaliação e comentário enviados com sucesso!'
      });
    }

    // Client one-time Phone Verification PIN (fast confirmation on /agendar)
    if (pathname === '/api/public/client/send-phone-pin' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const shopUid = toInt(body.uid, 0);
      const rawPhone = cleanStr(body.phone || '', 30);
      const digits = rawPhone.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        return sendJson(res, 400, { error: 'Digite um número de telefone válido com DDD/DDI (10 a 15 dígitos).' });
      }
      const pin = String(crypto.randomInt(100000, 999999));
      const ts = nowIso();
      const exp = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      db.prepare('INSERT INTO client_phone_pins (uid, phone, pin_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(shopUid, digits, hashSecret(pin), exp, ts);
      const shopRow = shopUid ? db.prepare('SELECT whatsapp_webhook_url, shop_name FROM shop_settings WHERE uid = ?').get(shopUid) : null;
      let waDispatched = false;
      if (shopRow && shopRow.whatsapp_webhook_url && /^https?:\/\//i.test(shopRow.whatsapp_webhook_url)) {
        try {
          const r = await fetch(shopRow.whatsapp_webhook_url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'phone_verify_pin', phone: digits, pin, message: `Seu código de verificação ${shopRow.shop_name || 'UltraBarber'}: ${pin}` }),
            signal: AbortSignal.timeout(5000)
          });
          waDispatched = r.ok;
        } catch {}
      }
      if (!waDispatched) return sendJson(res, 503, { error: 'Esta barbearia ainda não envia código por WhatsApp. Fale direto com ela.' });
      return sendJson(res, 200, { ok: true, wa_dispatched: true, message: 'Código de 6 dígitos enviado para o seu WhatsApp!' });
    }

    if (pathname === '/api/public/client/verify-phone-pin' && method === 'POST') {
      const body = await readJsonBody(req);
      const shopUid = toInt(body.uid, 0);
      const digits = cleanStr(body.phone || '', 30).replace(/\D/g, '');
      const pin = cleanStr(body.pin || '', 12).replace(/\s+/g, '');
      const row = db.prepare("SELECT * FROM client_phone_pins WHERE uid = ? AND phone = ? AND verified_at = '' ORDER BY id DESC LIMIT 1").get(shopUid, digits);
      if (!row || new Date(row.expires_at).getTime() < Date.now() || !verifySecret(pin, row.pin_hash)) {
        return sendJson(res, 401, { error: 'Código inválido ou expirado. Solicite um novo PIN.' });
      }
      const ts = nowIso();
      db.prepare('UPDATE client_phone_pins SET verified_at = ? WHERE id = ?').run(ts, row.id);
      db.prepare("UPDATE clients SET phone_verified = 1 WHERE uid = ? AND replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ','') LIKE ?").run(shopUid, `%${digits.slice(-9)}`);
      return sendJson(res, 200, { ok: true, verified: true, message: '✅ Telefone verificado com sucesso! Nas próximas visitas basta escolher a data e o horário.' });
    }

    // --- Owner Auth ---
    if (pathname === '/api/auth/register' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).trim().toLowerCase();
      const name = cleanStr(body.name || '', 80);
      const shopName = cleanStr(body.shop_name || '', 100);
      const password = String(body.password || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { error: 'Este e-mail é inválido. Informe um e-mail real (ex.: nome@gmail.com).' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'A senha deve ter pelo menos 6 caracteres.' });
      }
      const pending = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (pending && Number(pending.email_verified) === 0 && Number(pending.google_linked) !== 1 && Number(pending.onboarding_completed) !== 1) {
        // Nobody confirmed this e-mail yet: the sign-up simply starts again, and only the code opens the account.
        const left = codeWaitLeft(pending.email_verify_sent_at);
        if (left <= 0) {
          const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(pending.id) || {};
          const again = await sendWelcomeVerificationEmail(email, name || pending.name, pending.shop_name, shopRow.shop_access_code || '', '');
          if (!again.ok) return sendJson(res, 503, { error: 'Não conseguimos enviar o código agora. Tente de novo em alguns minutos.' });
          db.prepare('UPDATE users SET email_verify_sent_at = ?, email_verify_attempts = 0, email_verify_provider = ? WHERE id = ?').run(nowIso(), again.provider, pending.id);
        }
        db.prepare('UPDATE users SET name = ?, password_hash = ? WHERE id = ?').run(name || pending.name, hashSecret(password), pending.id);
        return sendJson(res, 202, { ok: true, needs_code: true, email, wait_seconds: Math.max(left, 0) || 60 });
      }
      if (pending) {
        return sendJson(res, 409, {
          error: 'Este e-mail já tem conta. Toque em Entrar ou em Esqueci minha senha.'
        });
      }
      const ts = nowIso();
      const verifyToken = crypto.randomBytes(32).toString('hex');
      const fallbackName = name || email.split('@')[0];
      const fallbackShop = shopName || 'Minha Barbearia';
      const info = db.prepare('INSERT INTO users (email, name, shop_name, password_hash, plan, email_verified, email_verify_token, email_verify_sent_at, onboarding_completed, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, ?)')
        .run(email, fallbackName, fallbackShop, hashSecret(password), 'free', verifyToken, ts, ts);
      const uid = Number(info.lastInsertRowid);
      const ownerIsBarber = body.owner_is_barber !== false && body.owner_is_barber !== 0 && body.owner_is_barber !== 'false';
      seedStarterData(uid, fallbackName, fallbackShop, ownerIsBarber);
      const newShopCode = generateEasyShopCode();
      db.prepare("UPDATE shop_settings SET shop_access_code = ? WHERE uid = ? AND (shop_access_code IS NULL OR shop_access_code = '')").run(newShopCode, uid);
      const proto = String(req.headers['x-forwarded-proto'] || (process.env.VERCEL === '1' ? 'https' : 'http')).split(',')[0].trim();
      const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
      const verifyUrl = `${proto}://${hostHdr}/api/auth/verify-email?token=${verifyToken}`;
      const mailRes = await sendWelcomeVerificationEmail(email, fallbackName, fallbackShop, newShopCode, verifyUrl);
      const autoVerifiedFallback = !mailRes || !mailRes.ok;
      if (autoVerifiedFallback) {
        db.prepare("UPDATE users SET email_verified = 1, email_verify_token = '' WHERE id = ?").run(uid);
      } else {
        // The app opens only after the code that was sent is typed.
        db.prepare('UPDATE users SET email_verify_provider = ? WHERE id = ?').run(mailRes.provider, uid);
        return sendJson(res, 202, { ok: true, needs_code: true, email, wait_seconds: 60 });
      }
      // Open directly inside the app into the blurred Profile Onboarding Modal (with explicit email verification badge inside Profile)
      return sendJson(res, 201, {
        ok: true,
        onboarding_required: true,
        email_verified: autoVerifiedFallback,
        email_sent: Boolean(mailRes && mailRes.ok),
        email,
        shop_access_code: newShopCode,
        user: { id: uid, email, name: fallbackName, shop_name: fallbackShop, plan: 'free', onboarding_completed: 0, email_verified: autoVerifiedFallback ? 1 : 0 },
        message: 'Conta criada! Complete os dados da barbearia para começar.'
      }, { 'Set-Cookie': [createOwnerSession(uid, req, null), ...trustDevice(uid, req)] });
    }

    if (pathname === '/api/auth/verify-email' && method === 'GET') {
      const token = cleanStr(parsedUrl.searchParams.get('token') || '', 120).trim();
      const userRow = token ? db.prepare('SELECT id, email, name, shop_name, email_verified FROM users WHERE email_verify_token = ?').get(token) : null;
      if (!userRow) {
        const htmlErr = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verificação — UltraBarber</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1120;color:#f8fafc;font-family:system-ui,sans-serif;padding:20px}.card{max-width:440px;width:100%;background:#111827;border:1px solid #334155;border-radius:16px;padding:28px;text-align:center}a{display:inline-block;margin-top:16px;background:#10b981;color:#052e16;font-weight:800;text-decoration:none;padding:12px 22px;border-radius:10px}</style></head><body><div class="card"><h2 style="color:#f87171;margin-top:0;">Link inválido ou já utilizado</h2><p style="color:#cbd5e1;">Este link de verificação já foi usado ou expirou. Volte à tela inicial para fazer login com seu Código Único, e-mail e senha.</p><a href="/">Clique para voltar à tela inicial de login</a></div></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlErr);
        return;
      }
      db.prepare("UPDATE users SET email_verified = 1, email_proved = 1, email_verify_token = '' WHERE id = ?").run(userRow.id);
      const shop = db.prepare('SELECT shop_access_code, shop_name FROM shop_settings WHERE uid = ?').get(userRow.id) || {};
      const code = escapeHtml(shop.shop_access_code || '');
      const htmlOk = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>E-mail verificado — UltraBarber</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1120;color:#f8fafc;font-family:system-ui,sans-serif;padding:20px}.card{max-width:480px;width:100%;background:#111827;border:1px solid #10b981;border-radius:16px;padding:28px;text-align:center}.code{font-family:monospace;font-size:28px;font-weight:900;letter-spacing:4px;color:#34d399;background:#0f172a;border:1px dashed #10b981;border-radius:12px;padding:14px;margin:16px 0}a{display:inline-block;margin-top:14px;background:#10b981;color:#052e16;font-weight:800;text-decoration:none;padding:13px 24px;border-radius:10px;font-size:15px}</style></head><body><div class="card"><div style="font-size:42px;margin-bottom:8px;">✅</div><h2 style="color:#6ee7b7;margin:0 0 8px;">E-mail verificado!</h2><p style="color:#e2e8f0;margin:0 0 12px;">Olá, <strong>${escapeHtml(userRow.name)}</strong>! Seja muito bem-vindo ao <strong>UltraBarber</strong>.</p><p style="color:#cbd5e1;font-size:14px;margin:0;">Esse é o seu <strong>Código de Acesso Único de Gerente</strong> — use-o toda vez que for fazer login junto com seu e-mail e senha:</p><div class="code">${code}</div><a href="/?verified=1">Clique para voltar à tela inicial de login</a></div></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(htmlOk);
      return;
    }

    if (pathname === '/api/auth/verify-email-code' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).trim().toLowerCase();
      const code = cleanStr(body.code || '', 20).replace(/\D/g, '');
      const password = String(body.password || '');
      if (!email || !/^\d{4,8}$/.test(code)) return sendJson(res, 400, { error: 'Digite o código que chegou no seu e-mail.' });
      if (password.length < 6) return sendJson(res, 400, { error: 'Por segurança, faça o cadastro de novo.' });
      const userRow = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (!userRow) return sendJson(res, 404, { error: 'Cadastro não encontrado. Faça o cadastro de novo.' });
      if (Number(userRow.email_verified) === 1) return sendJson(res, 409, { error: 'Este e-mail já foi confirmado. Entre com seu e-mail e senha.', already_verified: true });
      if (Date.now() - new Date(userRow.email_verify_sent_at || 0).getTime() > CODE_TTL_MS) return sendJson(res, 410, { error: 'O código venceu. Toque em Reenviar código.', expired: true });
      if (Number(userRow.email_verify_attempts) >= 5) return sendJson(res, 429, { error: 'Muitos erros. Toque em Reenviar código e tente de novo.', expired: true });
      // A shop already in use keeps its password: the code alone never opens it.
      const inUse = Number(userRow.onboarding_completed) === 1;
      if (inUse && !verifySecret(password, userRow.password_hash)) return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
      const shop = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(userRow.id) || {};
      const mine = String(shop.shop_access_code || '').replace(/\D/g, '');
      const right = userRow.email_verify_provider === 'mail' ? Boolean(mine) && code === mine : await verifySupabaseEmailOtp(email, code);
      if (!right) {
        db.prepare('UPDATE users SET email_verify_attempts = email_verify_attempts + 1 WHERE id = ?').run(userRow.id);
        return sendJson(res, 401, { error: 'Código incorreto. Confira o e-mail mais recente e tente de novo.' });
      }
      db.prepare("UPDATE users SET email_verified = 1, email_proved = 1, email_verify_token = '', email_verify_attempts = 0, password_hash = ? WHERE id = ?").run(hashSecret(password), userRow.id);
      ensureLicenseRow(userRow.id, userRow.plan);
      return sendJson(res, 200, { ok: true, verified: true, shop_access_code: shop.shop_access_code || '', message: 'E-mail confirmado!' },
        { 'Set-Cookie': [createOwnerSession(userRow.id, req, null), ...trustDevice(userRow.id, req)] });
    }

    // The person lost the main e-mail: registered phone + access code allow a new e-mail, which is then proved by a code.
    if (pathname === '/api/auth/lost-email' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns minutos.' });
      const body = await readJsonBody(req);
      const plain = (v) => String(v || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
      const phone = plain(body.phone); const access = plain(body.access_code);
      const newEmail = cleanStr(body.new_email, 120).trim().toLowerCase();
      if (phone.length < 10 || access.length < 4) return sendJson(res, 400, { error: 'Digite o telefone cadastrado, com DDD, e o seu código de acesso.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(newEmail)) return sendJson(res, 400, { error: 'Confira o novo e-mail. Ele parece incompleto.' });
      const today = nowIso().slice(0, 10);
      const near = db.prepare('SELECT u.*, s.shop_access_code, s.owner_whatsapp, s.shop_name AS shop FROM users u JOIN shop_settings s ON s.uid = u.id').all()
        .filter((u) => [u.phone, u.recovery_phone, u.owner_whatsapp].some((p) => plain(p) === phone));
      // Five mistakes a day for each account. Old four-digit codes are easier to guess, so those wait for a normal sign-in.
      const open = near.filter((u) => u.lost_fails < 5 || (plain(u.shop_access_code).length >= 6 && u.lost_fail_day !== today));
      if (near.length && !open.length) return sendJson(res, 429, { error: 'Muitos erros nesta conta. Tente de novo amanhã.' });
      const owner = open.find((u) => plain(u.shop_access_code) === access);
      if (!owner) {
        for (const u of open) db.prepare('UPDATE users SET lost_fails = ?, lost_fail_day = ? WHERE id = ?').run(u.lost_fail_day === today || plain(u.shop_access_code).length < 6 ? u.lost_fails + 1 : 1, today, u.id);
        return sendJson(res, 401, { error: 'Telefone ou código de acesso incorreto.' });
      }
      if (db.prepare('SELECT 1 FROM users WHERE lower(email) = ? AND id <> ?').get(newEmail, owner.id)) return sendJson(res, 409, { error: 'Este e-mail já tem outra conta. Use um diferente.' });
      let lost = {}; try { lost = JSON.parse(owner.lost_json || '{}'); } catch {}
      if (!body.code) {
        const left = codeWaitLeft(lost.sent_at);
        if (left > 0) return sendJson(res, 429, { error: `Já enviamos. Aguarde ${left} segundos para pedir de novo.`, wait_seconds: left });
        const code = String(crypto.randomInt(100000, 1000000));
        if (!canSendCodes() || !(await sendClientCode(newEmail, owner.name, code))) return sendJson(res, 503, { error: 'Não conseguimos enviar o código agora. Tente de novo em alguns minutos.' });
        db.prepare('UPDATE users SET lost_json = ? WHERE id = ?').run(JSON.stringify({ email: newEmail, hash: hashSecret(code), sent_at: nowIso(), tries: 0 }), owner.id);
        return sendJson(res, 200, { ok: true, sent: true, message: `Enviamos um código para ${newEmail}.` });
      }
      const password = String(body.new_password || '');
      if (password.length < 6) return sendJson(res, 400, { error: 'Crie uma senha com pelo menos 6 letras ou números.' });
      if (lost.email !== newEmail || !lost.hash || lost.tries >= 5 || Date.now() - new Date(lost.sent_at || 0).getTime() > CODE_TTL_MS) return sendJson(res, 410, { error: 'O código venceu. Peça outro.', expired: true });
      if (!verifySecret(String(body.code).replace(/\D/g, ''), lost.hash)) {
        db.prepare('UPDATE users SET lost_json = ? WHERE id = ?').run(JSON.stringify({ ...lost, tries: lost.tries + 1 }), owner.id);
        return sendJson(res, 401, { error: 'Código incorreto. Confira o e-mail mais recente.' });
      }
      db.prepare("UPDATE users SET email = ?, email_verified = 1, email_proved = 1, google_linked = 0, has_password = 1, password_hash = ?, lost_json = '{}', lost_fails = 0 WHERE id = ?").run(newEmail, hashSecret(password), owner.id);
      db.prepare('DELETE FROM sessions WHERE uid = ?').run(owner.id);
      db.prepare('DELETE FROM trusted_devices WHERE uid = ?').run(owner.id);
      logAudit(owner.id, owner.name || newEmail, 'OWNER_EMAIL_RECOVERED', 'user', owner.id, 'E-mail principal trocado com telefone e código de acesso');
      // The old address and the recovery address are told, in case it was not the owner.
      const notice = mailCard('O e-mail da sua conta foi trocado', `O acesso da <strong>${escapeHtml(owner.shop || 'sua barbearia')}</strong> agora usa outro e-mail.`, '', 'A troca foi feita com o telefone cadastrado e o código de acesso. Se não foi você, procure o suporte agora.');
      await Promise.all([...new Set([owner.email, owner.recovery_email])].filter((m) => m && m !== newEmail).map((m) => deliverBrandedEmail(m, 'UltraBarber — o e-mail da sua conta foi trocado', notice)));
      return sendJson(res, 200, { ok: true, message: 'Pronto! Conta recuperada.' }, { 'Set-Cookie': [createOwnerSession(owner.id, req, null), ...trustDevice(owner.id, req)] });
    }

    // New device: e-mail and password were right, and the person asks for the code again.
    if (pathname === '/api/auth/google-code' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Muitas tentativas. Aguarde alguns minutos.' });
      const body = await readJsonBody(req);
      const [id, token] = String(parseCookies(req).ub_google_wait || '').split('.');
      const owner = /^\d+$/.test(id || '') ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) : null;
      let wait = {}; try { wait = JSON.parse(owner?.google_wait || '{}'); } catch {}
      if (!owner || !token || wait.hash !== sha256(token) || wait.until < Date.now() || wait.tries >= 5) return sendJson(res, 410, { error: 'O tempo acabou. Toque em Entrar com Google de novo.', restart: true });
      const shop = db.prepare('SELECT shop_name, shop_access_code FROM shop_settings WHERE uid = ?').get(owner.id) || {};
      if (body.send) {
        const left = codeWaitLeft(owner.email_verify_sent_at);
        if (left > 0) return sendJson(res, 429, { error: `Já enviamos. Aguarde ${left} segundos para pedir de novo.`, wait_seconds: left });
        if (!canSendCodes() || !(await sendWelcomeVerificationEmail(owner.email, owner.name, shop.shop_name, shop.shop_access_code || '', '')).ok) return sendJson(res, 503, { error: 'Não conseguimos enviar agora. Tente em alguns minutos.' });
        db.prepare('UPDATE users SET email_verify_sent_at = ? WHERE id = ?').run(nowIso(), owner.id);
        return sendJson(res, 200, { ok: true, sent: true, message: `Código enviado para ${owner.email}. Olhe também a pasta de Spam.` });
      }
      const typed = String(body.code || '').replace(/\D/g, '');
      if (!typed || typed !== String(shop.shop_access_code || '').replace(/\D/g, '')) {
        db.prepare('UPDATE users SET google_wait = ? WHERE id = ?').run(JSON.stringify({ ...wait, tries: wait.tries + 1 }), owner.id);
        return sendJson(res, 401, { error: 'Código incorreto. É o código de acesso da sua barbearia, como UB-000000.' });
      }
      db.prepare("UPDATE users SET google_wait = '' WHERE id = ?").run(owner.id);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': [createOwnerSession(owner.id, req, null), ...trustDevice(owner.id, req), 'ub_google_wait=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'] });
    }

    if (pathname === '/api/auth/send-access-code' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Aguarde alguns instantes.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).trim().toLowerCase();
      if (!checkAuthRateLimit(`conta:${email}`)) return sendJson(res, 429, { error: 'Muitas tentativas nesta conta. Aguarde 5 minutos.' });
      const owner = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (!owner || !verifySecret(String(body.password || ''), owner.password_hash)) return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
      const left = codeWaitLeft(owner.email_verify_sent_at);
      if (left > 0) return sendJson(res, 429, { error: `Já enviamos. Aguarde ${left} segundos para pedir de novo.`, wait_seconds: left });
      const shop = db.prepare('SELECT shop_name, shop_access_code FROM shop_settings WHERE uid = ?').get(owner.id) || {};
      if (!canSendCodes() || !(await sendWelcomeVerificationEmail(owner.email, owner.name, shop.shop_name, shop.shop_access_code || '', '')).ok) return sendJson(res, 503, { error: 'Não conseguimos enviar agora. Tente em alguns minutos.' });
      db.prepare('UPDATE users SET email_verify_sent_at = ? WHERE id = ?').run(nowIso(), owner.id);
      return sendJson(res, 200, { ok: true, wait_seconds: 60, message: 'Código enviado. Olhe também a pasta de Spam.' });
    }

    if (pathname === '/api/auth/resend-verification' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'Aguarde alguns instantes antes de reenviar.' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).trim().toLowerCase();
      const userRow = db.prepare('SELECT id, email, name, shop_name, email_verified, email_verify_sent_at FROM users WHERE lower(email) = ?').get(email);
      if (!userRow) return sendJson(res, 404, { error: 'Esta conta não está cadastrada.' });
      if (userRow.email_verified) return sendJson(res, 200, { ok: true, message: 'Seu e-mail já está verificado! Você já pode fazer login.' });
      const left = codeWaitLeft(userRow.email_verify_sent_at);
      if (left > 0) return sendJson(res, 429, { error: `Aguarde ${left} segundos para pedir de novo.`, wait_seconds: left });
      const shop = db.prepare('SELECT shop_access_code, shop_name FROM shop_settings WHERE uid = ?').get(userRow.id) || {};
      const verifyToken = crypto.randomBytes(32).toString('hex');
      const ts = nowIso();
      const proto = String(req.headers['x-forwarded-proto'] || (process.env.VERCEL === '1' ? 'https' : 'http')).split(',')[0].trim();
      const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
      const verifyUrl = `${proto}://${hostHdr}/api/auth/verify-email?token=${verifyToken}`;
      const mailRes = await sendWelcomeVerificationEmail(userRow.email, userRow.name, shop.shop_name || userRow.shop_name, shop.shop_access_code || '', verifyUrl);
      if (!mailRes.ok) {
        return sendJson(res, 503, { error: 'Não conseguimos enviar agora. Tente de novo em alguns minutos.' });
      }
      db.prepare('UPDATE users SET email_verify_token = ?, email_verify_sent_at = ?, email_verify_attempts = 0, email_verify_provider = ? WHERE id = ?').run(verifyToken, ts, mailRes.provider || '', userRow.id);
      return sendJson(res, 200, { ok: true, wait_seconds: 60, message: '📧 Novo e-mail de verificação enviado! Confira sua Caixa de Entrada e a pasta de Spam.' });
    }

    // --- Multi-Shop Partner Login (Code + Email + Exclusive Password) & Owner-Controlled Recovery ---
    if (pathname === '/api/auth/partner-login' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const shopCode = cleanStr(body.shop_code, 30).toUpperCase();
      const email = cleanStr(body.email, 120).toLowerCase();
      const rawPwd = String(body.password || '');
      if (!shopCode || !email || !rawPwd) return sendJson(res, 400, { error: 'Informe o Código Único da Barbearia, seu e-mail e sua senha de sócio.' });
      const shop = db.prepare('SELECT * FROM shop_settings WHERE upper(shop_access_code) = ?').get(shopCode);
      if (!shop) return sendJson(res, 404, { error: 'Código da barbearia não encontrado. Peça o código atualizado ao dono principal.' });
      const partnerAny = db.prepare('SELECT * FROM partners WHERE uid = ? AND lower(email) = ?').get(shop.uid, email);
      if (partnerAny && !partnerAny.active) {
        return sendJson(res, 403, { error: 'Acesso negado: seu código de acesso foi revogado/bloqueado pelo gerente principal.' });
      }
      const partner = partnerAny && partnerAny.active ? partnerAny : null;
      if (!partner || !verifySecret(rawPwd, partner.password_hash)) {
        return sendJson(res, 401, { error: 'E-mail ou senha de sócio incorretos para esta barbearia.' });
      }
      const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(shop.uid);
      if (!owner) return sendJson(res, 404, { error: 'Conta principal não encontrada.' });
      ensureLicenseRow(owner.id, owner.plan);
      let perms = {};
      try { perms = JSON.parse(partner.permissions_json || '{}'); } catch {}
      logAudit(owner.id, `${partner.name} (${partner.role})`, 'PARTNER_LOGIN', 'partner', partner.id, `Acesso com código ${shopCode} e senha autenticada`);
      return sendJson(res, 200, {
        ok: true,
        user: { id: owner.id, email: partner.email, name: partner.name, shop_name: shop.shop_name, plan: owner.plan, role: partner.role, partner_id: partner.id, shop_access_code: shop.shop_access_code, permissions: perms }
      }, { 'Set-Cookie': createOwnerSession(owner.id, req, partner.id) });
    }

    if (pathname === '/api/auth/partner-recover/request' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const shopCode = cleanStr(body.shop_code, 30).toUpperCase();
      const email = cleanStr(body.email, 120).toLowerCase();
      const shop = db.prepare('SELECT * FROM shop_settings WHERE upper(shop_access_code) = ?').get(shopCode);
      if (!shop) return sendJson(res, 404, { error: 'Código da barbearia não encontrado.' });
      const partner = db.prepare('SELECT * FROM partners WHERE uid = ? AND lower(email) = ? AND active = 1').get(shop.uid, email);
      if (!partner) return sendJson(res, 404, { error: 'Sócio não encontrado nesta barbearia.' });
      const ts = nowIso();
      db.prepare('UPDATE partners SET pwd_reset_requested_at = ? WHERE id = ?').run(ts, partner.id);
      db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, read_flag, created_at) VALUES (?, 'security', ?, ?, 0, ?)")
        .run(shop.uid, `🔑 Sócio solicitou nova senha: ${partner.name}`, `O sócio/gerente ${partner.name} (${partner.email}) informou que esqueceu a senha de acesso. Vá em Planos & Config → Sócios e clique em "Gerar Nova Senha" para enviar uma nova senha exclusiva (a antiga será cancelada automaticamente).`, ts);
      return sendJson(res, 200, { ok: true, message: 'Solicitação enviada ao Gestor Principal! Assim que ele liberar sua nova senha exclusiva, a antiga será cancelada automaticamente.' });
    }

    if (pathname === '/api/auth/providers' && method === 'GET') {
      const hasGoogle = Boolean(String(process.env.GOOGLE_CLIENT_ID || '').trim() && String(process.env.GOOGLE_CLIENT_SECRET || '').trim());
      return sendJson(res, 200, {
        ok: true,
        google: { enabled: hasGoogle, reason: hasGoogle ? 'configured' : 'local_oauth_not_configured' }
      });
    }

    if (pathname === '/api/auth/google/start' && method === 'GET') {
      const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
      const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
      if (!clientId || !clientSecret) {
        return sendJson(res, 503, {
          ok: false,
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          error: 'O login oficial com Google requer GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET configurados na Vercel.'
        });
      }
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host || 'ultrabarber-oficial.vercel.app';
      const redirectUri = `${proto}://${host}/api/auth/google/callback`;
      const clientBack = safeClientReturn(parsedUrl.searchParams.get('client_return'));
      const stateTok = crypto.randomBytes(16).toString('hex');
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', 'openid email profile');
      authUrl.searchParams.set('prompt', 'select_account');
      authUrl.searchParams.set('state', stateTok);
      res.writeHead(302, {
        Location: authUrl.toString(),
        'Set-Cookie': [
          `ub_oauth_state=${stateTok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${proto === 'https' ? '; Secure' : ''}`,
          `ub_oauth_client=${encodeURIComponent(clientBack)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${clientBack ? 600 : 0}${proto === 'https' ? '; Secure' : ''}`
        ]
      });
      return res.end();
    }

    if (pathname === '/api/auth/google/callback' && method === 'GET') {
      const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
      const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
      const code = cleanStr(parsedUrl.searchParams.get('code') || '', 500);
      const stateParam = cleanStr(parsedUrl.searchParams.get('state') || '', 80);
      const cookieState = parseCookies(req).ub_oauth_state || '';
      let clientBack = '';
      try { clientBack = safeClientReturn(decodeURIComponent(parseCookies(req).ub_oauth_client || '')); } catch {}
      const failTo = (why) => clientBack ? `${clientBack}${clientBack.includes('?') ? '&' : '?'}google_erro=1` : `/?twa=1&oauth_err=${why}`;
      if (!clientId || !clientSecret || !code || !stateParam || stateParam !== cookieState) {
        res.writeHead(302, { Location: failTo('1') });
        return res.end();
      }
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host || 'ultrabarber-oficial.vercel.app';
      const redirectUri = `${proto}://${host}/api/auth/google/callback`;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code'
        }).toString()
      });
      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        res.writeHead(302, { Location: failTo('token') });
        return res.end();
      }
      const uiRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      const profile = await uiRes.json().catch(() => ({}));
      const email = cleanStr(profile.email || '', 120).toLowerCase();
      if (!email || !profile.email_verified) {
        res.writeHead(302, { Location: failTo('unverified') });
        return res.end();
      }
      const name = cleanStr(profile.name || email.split('@')[0] || 'Gerente', 80);
      if (clientBack) {
        const sub = `google:${cleanStr(profile.sub || '', 60)}`;
        let acc = db.prepare('SELECT * FROM client_accounts WHERE email = ?').get(email);
        if (!acc) {
          const made = db.prepare('INSERT INTO client_accounts (email, name, phone, google_sub, created_at) VALUES (?, ?, ?, ?, ?)').run(email, name, '', sub, nowIso());
          acc = { id: Number(made.lastInsertRowid) };
        } else if (acc.google_sub !== sub) {
          // The e-mail was never proved before: Google proves it now, so older passwords and sessions stop working.
          db.prepare("UPDATE client_accounts SET google_sub = ?, password_hash = '', verify_code_hash = '', email_proved = 1 WHERE id = ?").run(sub, acc.id);
          db.prepare('DELETE FROM client_sessions WHERE account_id = ?').run(acc.id);
        }
        res.writeHead(302, {
          Location: clientBack,
          'Set-Cookie': [createClientSession(acc.id, req), 'ub_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0', 'ub_oauth_client=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0']
        });
        return res.end();
      }
      let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (user) {
        if (Number(user.google_linked) !== 1 && Number(user.email_proved) !== 1) {
          // Nobody had proved this e-mail before. Google proves it now, so a password set by someone else stops working.
          db.prepare('UPDATE users SET password_hash = ?, has_password = 0 WHERE id = ?').run(hashSecret(crypto.randomBytes(18).toString('hex')), user.id);
          db.prepare('DELETE FROM sessions WHERE uid = ?').run(user.id);
        }
        db.prepare('UPDATE users SET email_verified = 1, email_proved = 1, google_linked = 1 WHERE id = ?').run(user.id);
        ensureLicenseRow(user.id, user.plan);
        // Same rule as the password: on a new device the access code is asked too.
        if (canSendCodes() && Number(user.onboarding_completed) === 1 && !isTrustedDevice(user.id, req)) {
          const wait = crypto.randomBytes(32).toString('hex');
          db.prepare('UPDATE users SET google_wait = ? WHERE id = ?').run(JSON.stringify({ hash: sha256(wait), until: Date.now() + CODE_TTL_MS, tries: 0 }), user.id);
          res.writeHead(302, { Location: '/?twa=1&google_codigo=1', 'Set-Cookie': [`ub_google_wait=${user.id}.${wait}; HttpOnly; SameSite=Lax; Path=/; Max-Age=900${isHttpsReq(req) ? '; Secure' : ''}`, 'ub_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'] });
          return res.end();
        }
        res.writeHead(302, {
          Location: Number(user.onboarding_completed) === 0 ? '/?twa=1&welcome=1' : '/?twa=1',
          'Set-Cookie': [
            createOwnerSession(user.id, req, null),
            ...trustDevice(user.id, req),
            'ub_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
          ]
        });
        return res.end();
      }
      // New Google user -> create account immediately & open DIRECTLY inside the app into the blurred Profile Onboarding Modal!
      const ts = nowIso();
      const randomPwd = crypto.randomBytes(18).toString('hex');
      const info = db.prepare('INSERT INTO users (email, name, shop_name, password_hash, plan, email_verified, email_proved, google_linked, has_password, onboarding_completed, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1, 0, 0, ?)')
        .run(email, name, '', hashSecret(randomPwd), 'free', ts);
      const uid = Number(info.lastInsertRowid);
      seedStarterData(uid, name, 'Minha Barbearia', true);
      const newShopCode = generateEasyShopCode();
      db.prepare("UPDATE shop_settings SET shop_access_code = ? WHERE uid = ? AND (shop_access_code IS NULL OR shop_access_code = '')").run(newShopCode, uid);
      ensureLicenseRow(uid, 'free');
      if (canSendCodes()) await sendWelcomeVerificationEmail(email, name, 'sua barbearia', newShopCode, '');
      res.writeHead(302, {
        Location: '/?twa=1&welcome=1',
        'Set-Cookie': [
          createOwnerSession(uid, req, null),
          ...trustDevice(uid, req),
          'ub_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
        ]
      });
      return res.end();
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const identifier = cleanStr(body.email, 120).trim();
      const email = identifier.toLowerCase();
      const digits = identifier.replace(/\D/g, '');
      const rawPwd = String(body.password || '');
      const accessCode = cleanStr(body.access_code || '', 30).toUpperCase();
      if (!email || !rawPwd) return sendJson(res, 400, { error: 'Informe seu e-mail e sua senha.' });
      if (!checkAuthRateLimit(`conta:${email}`)) return sendJson(res, 429, { error: 'Muitas tentativas nesta conta. Aguarde 5 minutos.' });

      // 1. Owner login: email/phone + password + verified email. The shop code is only checked when it was typed.
      let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
      if (!user && digits.length >= 10) {
        const sRow = db.prepare("SELECT uid FROM shop_settings WHERE replace(replace(replace(replace(owner_whatsapp,'(',''),')',''),'-',''),' ','') LIKE ? OR replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ','') LIKE ?").get(`%${digits.slice(-9)}`, `%${digits.slice(-9)}`);
        if (sRow) user = db.prepare('SELECT * FROM users WHERE id = ?').get(sRow.uid);
      }
      if (user && verifySecret(rawPwd, user.password_hash)) {
        const shop = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(user.id);
        if (shop && (!accessCode || String(shop.shop_access_code || '').toUpperCase() === accessCode)) {
          if (Number(user.email_verified) === 0) {
            return sendJson(res, 403, {
              error: 'Seu e-mail ainda não foi verificado. Confira sua Caixa de Entrada (e Spam) e verifique seu e-mail antes de fazer login.',
              needs_verification: true,
              email: user.email
            });
          }
          if (canSendCodes() && Number(user.email_proved) === 1 && !accessCode && !isTrustedDevice(user.id, req)) {
            return sendJson(res, 403, { needs_access_code: true, email: user.email, error: 'Este aparelho é novo para nós. Digite também o seu código, que está no e-mail de boas-vindas.' });
          }
          ensureLicenseRow(user.id, user.plan);
          return sendJson(res, 200, { ok: true, user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan, role: 'dono', shop_access_code: shop.shop_access_code } }, { 'Set-Cookie': [createOwnerSession(user.id, req, null), ...trustDevice(user.id, req)] });
        }
      }

      // 2. Partner / Subgerente / Sócio / Caixa login — matched strictly by partner personal code (SUB-/SOC-/CXA-) or shop code + email/phone + password
      let partnerCandidates = db.prepare('SELECT * FROM partners WHERE lower(email) = ? AND active = 1').all(email);
      if (!partnerCandidates.length && digits.length >= 10) {
        partnerCandidates = db.prepare("SELECT * FROM partners WHERE active = 1 AND replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ','') LIKE ?").all(`%${digits.slice(-9)}`);
      }
      // Without a code, a partner enters only when the password fits a single shop.
      const samePassword = partnerCandidates.filter((x) => verifySecret(rawPwd, x.password_hash));
      if (!accessCode && samePassword.length > 1) {
        return sendJson(res, 409, { error: 'Você participa de mais de uma barbearia. Digite o código da que quer abrir.', needs_code: true });
      }
      for (const partner of samePassword) {
        const shop = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(partner.uid);
        const prefix = String(partner.role || '').startsWith('subgerente') ? 'SUB' : (partner.role === 'caixa' ? 'CXA' : 'SOC');
        const partnerCode = `${prefix}-${String(partner.id).padStart(4, '0')}`;
        const shopCodeMatch = shop && shop.shop_access_code && shop.shop_access_code.toUpperCase() === accessCode;
        if (accessCode && partnerCode !== accessCode && !shopCodeMatch) continue;
        const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(partner.uid);
        if (owner) {
          ensureLicenseRow(owner.id, owner.plan);
          let perms = {};
          try { perms = JSON.parse(partner.permissions_json || '{}'); } catch {}
          return sendJson(res, 200, {
            ok: true,
            user: { id: owner.id, email: partner.email, name: partner.name, shop_name: owner.shop_name, plan: owner.plan, role: partner.role, permissions: perms }
          }, { 'Set-Cookie': createOwnerSession(owner.id, req, partner.id) });
        }
      }

      // 3. Barber login directly from unified main screen — matched strictly by barber_code or shop_access_code + email/phone + PIN
      let barberCandidates = [];
      if (email) {
        barberCandidates = db.prepare('SELECT * FROM barbers WHERE lower(email) = ? AND active = 1').all(email);
      }
      if (!barberCandidates.length && digits.length >= 10) {
        barberCandidates = db.prepare("SELECT * FROM barbers WHERE active = 1 AND replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ','') LIKE ?").all(`%${digits.slice(-9)}`);
      }
      if (!barberCandidates.length && accessCode) {
        barberCandidates = db.prepare('SELECT * FROM barbers WHERE upper(barber_code) = ? AND active = 1').all(accessCode);
      }
      // Barber PINs are short, so a barber always needs the code too.
      if (!accessCode && barberCandidates.some((b) => verifySecret(rawPwd, b.pin_hash))) {
        return sendJson(res, 400, { error: 'Barbeiro: digite também o código da barbearia. Peça ao gerente.', needs_code: true });
      }
      const matchedBarber = Boolean(accessCode) && barberCandidates.find((b) => {
        if (!verifySecret(rawPwd, b.pin_hash)) return false;
        if (String(b.barber_code || '').toUpperCase() === accessCode) return true;
        const sRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(b.uid);
        return Boolean(sRow && String(sRow.shop_access_code || '').toUpperCase() === accessCode);
      });
      if (matchedBarber) {
        return sendJson(res, 200, { ok: true, role: 'barber', redirect: '/barber' }, { 'Set-Cookie': createBarberSession(matchedBarber.uid, matchedBarber.id, req) });
      }

      return sendJson(res, 401, { error: accessCode ? 'Código, e-mail ou senha incorretos.' : 'E-mail ou senha incorretos. Se ainda não tem conta, toque em Criar conta.' });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const token = parseCookies(req).ub_session;
      if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'ub_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getSessionUser(req);
      if (!user) return sendJson(res, 200, { authenticated: false, user: null });
      const settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(user.id);
      const licRec = ensureLicenseRow(user.id, user.plan);
      const license = evaluateLicense(licRec);
      const uFlags = db.prepare('SELECT email_verified, onboarding_completed, google_linked FROM users WHERE id = ?').get(user.id) || {};
      return sendJson(res, 200, {
        authenticated: true,
        version: APP_VERSION,
        user: {
          id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan,
          role: user.role, permissions: user.permissions, unit_id: user.unit_id,
          email_verified: Number(uFlags.email_verified ?? 1) === 1,
          onboarding_completed: Number(uFlags.onboarding_completed ?? 1) === 1,
          google_linked: Number(uFlags.google_linked ?? 0) === 1
        },
        settings: settings ? { ...settings, has_custom_admin_pin: Boolean(settings.admin_pin_hash), admin_pin_hash: undefined } : null,
        license,
        update: getUpdateCache()
      });
    }

    // --- BARBER PORTAL API (/api/barber/*) — Strict Tenant-Isolated Login + Read-Only Commissions ---
    if (pathname === '/api/barber/login' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const portalToken = cleanStr(body.token, 80);
      const identifier = cleanStr(body.identifier || body.barber_code || '', 120).trim();
      const shopEmail = cleanStr(body.shop_email || '', 120).toLowerCase();
      const pin = String(body.pin || '');
      let barber = null;
      if (portalToken) {
        barber = db.prepare('SELECT * FROM barbers WHERE portal_token = ?').get(portalToken);
      } else if (identifier) {
        const low = identifier.toLowerCase();
        const digits = identifier.replace(/\D/g, '');
        if (low.includes('@')) {
          barber = db.prepare('SELECT * FROM barbers WHERE LOWER(email) = ? ORDER BY active DESC, id DESC LIMIT 1').get(low);
        } else if (digits.length === 11 || digits.length === 10) {
          barber = db.prepare(`
            SELECT * FROM barbers
            WHERE (
              replace(replace(replace(cpf, '.', ''), '-', ''), ' ', '') = ?
              OR replace(replace(replace(replace(phone, '(', ''), ')', ''), '-', ''), ' ', '') = ?
            )
            ORDER BY active DESC, id DESC LIMIT 1
          `).get(digits, digits);
        }
        if (!barber && shopEmail) {
          const owner = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(shopEmail);
          if (owner) barber = db.prepare('SELECT * FROM barbers WHERE uid = ? AND LOWER(barber_code) = LOWER(?) ORDER BY active DESC, id DESC LIMIT 1').get(owner.id, identifier);
        } else if (!barber) {
          const tenantCount = db.prepare('SELECT COUNT(DISTINCT uid) AS c FROM barbers').get().c;
          if (tenantCount === 1) {
            barber = db.prepare('SELECT * FROM barbers WHERE LOWER(barber_code) = LOWER(?) ORDER BY active DESC, id DESC LIMIT 1').get(identifier);
          } else {
            return sendJson(res, 400, { error: 'Informe seu E-mail, CPF ou Telefone cadastrado (ou escaneie o QR Code da barbearia).' });
          }
        }
      }
      if (!barber) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
      const rev = evaluateBarberRevocation(barber);
      if (rev.expired) {
        return sendJson(res, 403, { error: 'Acesso encerrado definitivamente: o prazo de 1 ano para consulta após a revogação expirou.' });
      }
      if (!barber.pin_hash || !verifySecret(pin, barber.pin_hash)) {
        return sendJson(res, 401, { error: 'Senha do barbeiro incorreta.' });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          revoked_readonly: rev.revoked,
          revoked_at: rev.revokedAt,
          archive_expires_at: rev.archiveExpiresAt,
          barber: { id: barber.id, name: barber.name, barber_code: barber.barber_code, commission_pct: barber.commission_pct }
        },
        { 'Set-Cookie': createBarberSession(barber.uid, barber.id, req) }
      );
    }

    // --- Barber Password Recovery by Email + Automatic Security Alert to Owner Central (v3.2.1) ---
    if (pathname === '/api/barber/recover/request' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).toLowerCase();
      if (!email || !email.includes('@')) return sendJson(res, 400, { error: 'Informe o e-mail cadastrado pelo dono da barbearia.' });
      const isLocal = PC_DO_CRIADOR;
      const barber = db.prepare('SELECT * FROM barbers WHERE LOWER(email) = ? AND active = 1').get(email);
      let previewCode;
      if (barber) {
        const code = String(Math.floor(100000 + Math.random() * 900000));
        db.prepare('INSERT INTO barber_pwd_resets (uid, barber_id, code_hash, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)')
          .run(barber.uid, barber.id, hashSecret(code), Date.now() + 15 * 60 * 1000, nowIso());
        if (isLocal) previewCode = code;
      }
      return sendJson(res, 200, {
        ok: true,
        message: 'Se o e-mail estiver cadastrado como barbeiro ativo, enviamos um código de 6 dígitos para redefinir sua senha.',
        local_preview_code: previewCode
      });
    }

    if (pathname === '/api/barber/recover/confirm' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).toLowerCase();
      const code = cleanStr(body.code || '', 12);
      const newPin = String(body.new_pin || '');
      if (!email || !code || newPin.length < 4) {
        return sendJson(res, 400, { error: 'Informe e-mail, código de 6 dígitos e nova senha (mín. 4 caracteres).' });
      }
      const barber = db.prepare('SELECT * FROM barbers WHERE LOWER(email) = ? AND active = 1').get(email);
      if (!barber) return sendJson(res, 400, { error: 'Código inválido ou expirado.' });
      const rec = db.prepare('SELECT * FROM barber_pwd_resets WHERE barber_id = ? AND used = 0 AND expires_at >= ? ORDER BY id DESC LIMIT 1').get(barber.id, Date.now());
      if (!rec || !verifySecret(code, rec.code_hash)) {
        return sendJson(res, 400, { error: 'Código inválido ou expirado.' });
      }
      const ts = nowIso();
      db.prepare('UPDATE barber_pwd_resets SET used = 1 WHERE id = ?').run(rec.id);
      db.prepare('UPDATE barbers SET pin_hash = ? WHERE id = ?').run(hashSecret(newPin), barber.id);
      db.prepare('DELETE FROM barber_sessions WHERE barber_id = ?').run(barber.id);
      const details = `Barbeiro ${barber.name} (Cód: ${barber.barber_code || '-'} · E-mail: ${barber.email || '-'} · Tel: ${barber.phone || '-'} · CPF: ${barber.cpf || '-'}) alterou a senha de acesso via recuperação por e-mail em ${ts}. Verifique a atividade e, se necessário, altere a senha ou bloqueie o acesso em Barbeiros & Serviços.`;
      db.prepare('INSERT INTO owner_alerts (uid, kind, title, details, barber_id, read_flag, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .run(barber.uid, 'barber_pwd_reset', `🔐 Alteração de Senha — Barbeiro ${barber.name}`, details, barber.id, ts);
      logAudit(barber.uid, barber.email || barber.name, 'BARBER_PWD_RECOVERED', 'barber', barber.id, details);
      return sendJson(res, 200, { ok: true, message: 'Senha do barbeiro redefinida com sucesso! O dono da barbearia foi notificado por segurança.' });
    }

    if (pathname === '/api/barber/logout' && method === 'POST') {
      const token = parseCookies(req).ub_barber_session;
      if (token) db.prepare('DELETE FROM barber_sessions WHERE token = ?').run(token);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'ub_barber_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    if (pathname === '/api/barber/me' && method === 'GET') {
      const bs = getBarberSession(req);
      if (!bs) return sendJson(res, 200, { ok: true, authenticated: false });
      const rev = bs._rev || evaluateBarberRevocation(bs);
      const localToday = localDateStr();
      const cutoffIso = rev.revoked ? rev.revokedAt : null;

      // Sanitized sales (ZERO client_phone or client_email exposed to barber; only client name + client_code + service/value/date/status)
      const sanitizeSale = (row) => ({
        id: row.id,
        client_label: row.client_label,
        client_code: row.client_code || (row.client_id ? `CLI-${String(row.client_id).padStart(3, '0')}` : 'AVULSO'),
        total_cents: row.total_cents,
        commission_pct: row.commission_pct,
        commission_cents: row.commission_cents,
        payment_status: row.payment_status,
        payment_method: row.payment_method,
        notes: row.notes || '',
        created_at: row.created_at
      });

      const allSalesRaw = cutoffIso
        ? db.prepare(`
            SELECT s.id, s.client_id, s.client_label, COALESCE(c.client_code, '') AS client_code,
                   s.total_cents, s.commission_pct, s.commission_cents, s.payment_status, s.payment_method, s.notes, s.created_at
            FROM sales s LEFT JOIN clients c ON c.id = s.client_id
            WHERE s.uid = ? AND s.barber_id = ? AND s.created_at <= ?
            ORDER BY s.id DESC LIMIT 200
          `).all(bs.uid, bs.barber_id, cutoffIso)
        : db.prepare(`
            SELECT s.id, s.client_id, s.client_label, COALESCE(c.client_code, '') AS client_code,
                   s.total_cents, s.commission_pct, s.commission_cents, s.payment_status, s.payment_method, s.notes, s.created_at
            FROM sales s LEFT JOIN clients c ON c.id = s.client_id
            WHERE s.uid = ? AND s.barber_id = ?
            ORDER BY s.id DESC LIMIT 100
          `).all(bs.uid, bs.barber_id);
      const allSales = allSalesRaw.map(sanitizeSale);
      const salesToday = rev.revoked
        ? []
        : allSales.filter((s) => String(s.created_at || '').startsWith(localToday));

      const payouts = cutoffIso
        ? db.prepare('SELECT * FROM commission_payouts WHERE uid = ? AND barber_id = ? AND paid_at <= ? ORDER BY id DESC LIMIT 100').all(bs.uid, bs.barber_id, cutoffIso)
        : db.prepare('SELECT * FROM commission_payouts WHERE uid = ? AND barber_id = ? ORDER BY id DESC LIMIT 50').all(bs.uid, bs.barber_id);

      const balances = cutoffIso
        ? (() => {
            const earned = allSales.reduce((acc, s) => acc + Number(s.commission_cents || 0), 0);
            const gross = allSales.reduce((acc, s) => acc + Number(s.total_cents || 0), 0);
            const paid = payouts.reduce((acc, p) => acc + Number(p.amount_cents || 0), 0);
            return {
              sales_count: allSales.length,
              gross_cents: gross,
              commission_earned_cents: earned,
              commission_paid_cents: paid,
              commission_balance_cents: Math.max(0, earned - paid)
            };
          })()
        : getBarberBalances(bs.uid, bs.barber_id);

      const activeTickets = rev.revoked
        ? []
        : db.prepare("SELECT * FROM commission_payout_tickets WHERE uid = ? AND barber_id = ? AND status = 'pendente' AND expires_at > ? ORDER BY id DESC").all(bs.uid, bs.barber_id, Date.now());

      // Read-Only Barber Schedule: ONLY this barber's appointments (NO phone/email, NO edit capability)
      const appointments_upcoming = rev.revoked
        ? []
        : db.prepare(`
            SELECT a.id, a.client_label, COALESCE(c.client_code, '') AS client_code, COALESCE(s.name, 'Serviço') AS service_name,
                   a.scheduled_at, a.duration_min, a.price_cents, a.status, COALESCE(a.is_exclusive, 0) AS is_exclusive
            FROM appointments a
            LEFT JOIN services s ON s.id = a.service_id
            LEFT JOIN clients c ON c.id = a.client_id
            WHERE a.uid = ? AND a.barber_id = ? AND substr(a.scheduled_at,1,10) >= ? AND a.status NOT IN ('cancelado', 'concluido')
            ORDER BY a.scheduled_at ASC, a.id ASC LIMIT 80
          `).all(bs.uid, bs.barber_id, localToday);

      const appointments_done = cutoffIso
        ? db.prepare(`
            SELECT a.id, a.client_label, COALESCE(c.client_code, '') AS client_code, COALESCE(s.name, 'Serviço') AS service_name,
                   a.scheduled_at, a.duration_min, a.price_cents, a.status, COALESCE(a.is_exclusive, 0) AS is_exclusive
            FROM appointments a
            LEFT JOIN services s ON s.id = a.service_id
            LEFT JOIN clients c ON c.id = a.client_id
            WHERE a.uid = ? AND a.barber_id = ? AND a.status = 'concluido' AND a.scheduled_at <= ?
            ORDER BY a.scheduled_at DESC, a.id DESC LIMIT 100
          `).all(bs.uid, bs.barber_id, cutoffIso)
        : db.prepare(`
            SELECT a.id, a.client_label, COALESCE(c.client_code, '') AS client_code, COALESCE(s.name, 'Serviço') AS service_name,
                   a.scheduled_at, a.duration_min, a.price_cents, a.status, COALESCE(a.is_exclusive, 0) AS is_exclusive
            FROM appointments a
            LEFT JOIN services s ON s.id = a.service_id
            LEFT JOIN clients c ON c.id = a.client_id
            WHERE a.uid = ? AND a.barber_id = ? AND a.status = 'concluido'
            ORDER BY a.scheduled_at DESC, a.id DESC LIMIT 50
          `).all(bs.uid, bs.barber_id);

      // Read-Only Available Slots Today (empty when revoked)
      const available_slots_today = rev.revoked
        ? []
        : computeAvailableSlots(bs.uid, localToday, bs.barber_id, 30)
            .filter((sl) => sl.available)
            .map((sl) => sl.time);

      return sendJson(res, 200, {
        ok: true,
        authenticated: true,
        revoked_readonly: rev.revoked,
        revoked_at: rev.revokedAt,
        archive_expires_at: rev.archiveExpiresAt,
        barber: { id: bs.barber_id, name: bs.name, barber_code: bs.barber_code, commission_pct: bs.commission_pct },
        shop: { name: bs.shop_name, logo_data_url: bs.logo_data_url, theme: bs.theme },
        balances,
        sales_today: salesToday,
        sales_history: allSales,
        payouts,
        active_tickets: activeTickets,
        appointments_upcoming,
        appointments_done,
        available_slots_today
      });
    }

    if (pathname === '/api/barber/payout-ticket' && method === 'POST') {
      const bs = getBarberSession(req);
      if (!bs) return sendJson(res, 401, { error: 'BARBER_AUTH_REQUIRED' });
      if (bs._rev && bs._rev.revoked) {
        return sendJson(res, 403, { error: 'Acesso em modo consulta (revogado): você pode visualizar e imprimir seu histórico, mas não gerar novos tickets de baixa.' });
      }
      const body = await readJsonBody(req);
      const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(bs.barber_id, bs.uid);
      if (!barber || !verifySecret(String(body.pin || ''), barber.pin_hash)) {
        return sendJson(res, 401, { error: 'Confirme com sua senha de barbeiro para gerar o QR Code de baixa.' });
      }
      const balances = getBarberBalances(bs.uid, bs.barber_id);
      if (balances.commission_balance_cents <= 0) {
        return sendJson(res, 400, { error: 'Você não possui saldo de comissão pendente para receber.' });
      }
      const payoutType = body.payout_type === 'parcial' ? 'parcial' : 'total';
      const amountCents = payoutType === 'total' ? balances.commission_balance_cents : toInt(body.amount_cents, 0);
      if (amountCents <= 0 || amountCents > balances.commission_balance_cents) {
        return sendJson(res, 400, { error: `Valor inválido. Saldo disponível: R$ ${(balances.commission_balance_cents / 100).toFixed(2)}.` });
      }

      const ticketCode = String(crypto.randomInt(100000, 999999));
      const token = crypto.randomBytes(16).toString('hex');
      const expiresAt = Date.now() + PAYOUT_TICKET_TTL_MS;
      const ts = nowIso();
      const info = db
        .prepare(
          `INSERT INTO commission_payout_tickets (uid, barber_id, ticket_code, token, payout_type, amount_cents, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, ?)`
        )
        .run(bs.uid, bs.barber_id, ticketCode, token, payoutType, amountCents, expiresAt, ts);

      const qrPayload = JSON.stringify({
        type: 'ULTRABARBER_PAYOUT',
        code: ticketCode,
        token,
        barber: barber.name,
        payout_type: payoutType.toUpperCase(),
        amount_cents: amountCents
      });
      const waMsg = `Olá! Solicitação de baixa de comissão (${payoutType.toUpperCase()}) de ${barber.name}: R$ ${(amountCents / 100).toFixed(2)}. Código válido por 3 minutos: ${ticketCode}`;

      return sendJson(res, 201, {
        ok: true,
        ticket: {
          id: Number(info.lastInsertRowid),
          ticket_code: ticketCode,
          token,
          payout_type: payoutType,
          amount_cents: amountCents,
          expires_at: expiresAt,
          ttl_seconds: 180,
          qr_svg: generateQrSvg(qrPayload, 230),
          whatsapp_share_url: `https://wa.me/?text=${encodeURIComponent(waMsg)}`
        }
      });
    }

    // --- OWNER AUTHENTICATED API ---
    if (pathname.startsWith('/api/')) {
      const user = getSessionUser(req);
      // V7.9.0: Offline-sync idempotency guard (prevents duplicate cash/sale/client writes if network flickers)
      const idemKey = String(req.headers['x-idempotency-key'] || '').trim().slice(0, 120);
      if (idemKey && user && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const scopedKey = `${user.id}:${method}:${pathname}:${idemKey}`;
        if (OFFLINE_IDEM_CACHE.has(scopedKey)) {
          return sendJson(res, 200, { ok: true, deduplicated: true, idempotency_key: idemKey });
        }
        OFFLINE_IDEM_CACHE.set(scopedKey, Date.now());
        if (OFFLINE_IDEM_CACHE.size > 2000) {
          const oldest = OFFLINE_IDEM_CACHE.keys().next().value;
          if (oldest) OFFLINE_IDEM_CACHE.delete(oldest);
        }
      }
      if (!user) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const uid = user.id;

      // Strict Server-Side RBAC Enforcement for ALL non-owner roles (gerente, subgerente_local, subgerente_geral, socio, caixa)
      const isRestrictedRole = Boolean(user.role && user.role !== 'dono' && user.role !== 'socio_gerente');
      if (isRestrictedRole) {
        const p = user.permissions || {};
        if (pathname.match(/^\/api\/clients\/\d+$/) && method === 'DELETE' && !p.clientes_delete) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para excluir clientes. Solicite autorização ao Gerente Principal.' });
        }
        if ((pathname.startsWith('/api/cash') || pathname.startsWith('/api/commissions')) && !p.caixa) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para acessar Caixa/Comissões. Solicite autorização ao Gerente Principal.' });
        }
        if (pathname.startsWith('/api/inventory') && !p.estoque) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para acessar o Estoque. Solicite autorização ao Gerente Principal.' });
        }
        if ((pathname.startsWith('/api/barbers') || pathname.startsWith('/api/services')) && method !== 'GET' && !p.cadastros) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para alterar Barbeiros/Serviços. Solicite autorização ao Gerente Principal.' });
        }
        if ((pathname.startsWith('/api/settings') || pathname === '/api/export/json') && method !== 'GET' && !p.config) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para alterar Configurações/Planos. Solicite autorização ao Gerente Principal.' });
        }
        if (pathname.startsWith('/api/partners') || pathname === '/api/auth/account') {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Apenas o Gerente Principal ou Sócio-Gerente pode gerenciar acessos ou excluir a conta.' });
        }
        // Branch restriction check on /api/units/:id/*
        const unitScopeMatch = pathname.match(/^\/api\/units\/(\d+)/);
        if (unitScopeMatch) {
          const targetUnitId = Number(unitScopeMatch[1]);
          const allowedIds = Array.isArray(p.allowed_unit_ids) && p.allowed_unit_ids.length
            ? p.allowed_unit_ids.map(Number)
            : (user.unit_id ? [Number(user.unit_id)] : null);
          if (allowedIds && !allowedIds.includes(targetUnitId)) {
            return sendJson(res, 403, { error: 'BRANCH_ACCESS_DENIED: Você não tem autorização para acessar esta filial. Solicite liberação ao Gerente Principal.' });
          }
        }
      }
      const licRec = ensureLicenseRow(uid, user.plan);
      const license = evaluateLicense(licRec);

      // System Status & Subtle Update Check
      if (pathname === '/api/system/status' && method === 'GET') {
        const auditCount = db.prepare('SELECT COUNT(*) AS c FROM audit_log WHERE uid = ?').get(uid).c;
        return sendJson(res, 200, { ok: true, version: APP_VERSION, license, update: getUpdateCache(), audit_count: auditCount });
      }
      if (pathname === '/api/system/check-update' && method === 'POST') {
        const upd = await checkRemoteUpdate(APP_VERSION);
        const updatedLic = touchLicenseOnlineCheck(uid, upd.online);
        return sendJson(res, 200, { ok: true, version: APP_VERSION, update: upd, license: updatedLic });
      }

      // Block mutating operational calls if fraud_blocked
      if (license.fraud_blocked && !['GET', 'HEAD'].includes(method) && pathname !== '/api/system/check-update') {
        return sendJson(res, 423, { error: license.notice, incident_code: license.incident_code });
      }

      // Unified Ultra-Fast Bootstrap (replaces 12 parallel roundtrips with 1 gzipped call!)
      if (pathname === '/api/bootstrap' && method === 'GET') {
        const today = nowIso().slice(0, 10);
        const monthPrefix = today.slice(0, 7);
        const dateFilter = cleanStr(parsedUrl.searchParams.get('date') || '', 10);
        const barberFilter = toInt(parsedUrl.searchParams.get('barber_id'), 0);
        const clientQ = cleanStr(parsedUrl.searchParams.get('q') || '', 80).toLowerCase();

        const apptsToday = db.prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status != 'cancelado'").get(uid, today).c;
        const apptsCompletedToday = db.prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status = 'concluido'").get(uid, today).c;
        const cashToday = db.prepare(
          `SELECT COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
                  COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
                  COALESCE(SUM(commission_cents), 0) AS comm_cents
           FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,10) = ?`
        ).get(uid, today);
        const cashMonth = db.prepare(
          `SELECT COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
                  COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
                  COALESCE(SUM(commission_cents), 0) AS comm_cents
           FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,7) = ?`
        ).get(uid, monthPrefix);
        const totalClients = db.prepare('SELECT COUNT(*) AS c FROM clients WHERE uid = ?').get(uid).c;
        const lowStockCount = db.prepare('SELECT COUNT(*) AS c FROM inventory WHERE uid = ? AND qty <= min_qty').get(uid).c;
        const pendingSales = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(total_cents), 0) AS total_cents FROM sales WHERE uid = ? AND payment_status = 'pendente'").get(uid);
        const allBarbersForDash = db.prepare('SELECT id, barber_code, name, commission_pct, active, deleted_at FROM barbers WHERE uid = ? ORDER BY active DESC, id ASC').all(uid);
        const commissionsByBarber = allBarbersForDash.map((b) => ({ ...b, ...getBarberBalances(uid, b.id) }));

        const barbers = db.prepare(
          'SELECT id, barber_code, name, specialty, phone, pix_key, commission_pct, portal_token, active, deleted_at, created_at FROM barbers WHERE uid = ? ORDER BY active DESC, id ASC'
        ).all(uid);
        const services = db.prepare('SELECT * FROM services WHERE uid = ? AND active = 1 ORDER BY id ASC').all(uid);

        const rawClients = db.prepare('SELECT * FROM clients WHERE uid = ? ORDER BY name ASC').all(uid);
        const clients = clientQ
          ? rawClients.filter((c) => `${c.name || ''} ${c.phone || ''}`.toLowerCase().includes(clientQ))
          : rawClients;
        const cancelDebts = db.prepare("SELECT * FROM client_cancel_debts WHERE uid = ? AND status = 'pendente' ORDER BY id DESC").all(uid);

        const allAppointments = db.prepare(
          `SELECT a.*, b.name AS barber_name, b.barber_code, s.name AS service_name, c.name AS client_name
           FROM appointments a
           LEFT JOIN barbers b ON b.id = a.barber_id
           LEFT JOIN services s ON s.id = a.service_id
           LEFT JOIN clients c ON c.id = a.client_id
           WHERE a.uid = ?
           ORDER BY a.scheduled_at DESC LIMIT 300`
        ).all(uid);
        const appointments = (dateFilter || barberFilter)
          ? allAppointments.filter((a) => (!dateFilter || String(a.scheduled_at || '').startsWith(dateFilter)) && (!barberFilter || Number(a.barber_id) === barberFilter))
          : allAppointments;

        const blocks = db.prepare(
          `SELECT bl.*, b.name AS barber_name FROM barber_blocks bl LEFT JOIN barbers b ON b.id = bl.barber_id WHERE bl.uid = ? ORDER BY bl.start_at DESC LIMIT 120`
        ).all(uid);
        const sales = db.prepare(
          `SELECT s.*, b.name AS barber_name, c.name AS client_name
           FROM sales s
           LEFT JOIN barbers b ON b.id = s.barber_id
           LEFT JOIN clients c ON c.id = s.client_id
           WHERE s.uid = ?
           ORDER BY s.created_at DESC LIMIT 200`
        ).all(uid);
        const cashEntries = db.prepare(
          `SELECT ce.*, b.name AS barber_name FROM cash_entries ce LEFT JOIN barbers b ON b.id = ce.barber_id WHERE ce.uid = ? ORDER BY ce.occurred_at DESC, ce.id DESC LIMIT 250`
        ).all(uid);
        const payouts = db.prepare(
          `SELECT p.*, b.name AS barber_name, b.barber_code FROM commission_payouts p LEFT JOIN barbers b ON b.id = p.barber_id WHERE p.uid = ? ORDER BY p.created_at DESC LIMIT 120`
        ).all(uid);
        const stockItems = db.prepare('SELECT * FROM inventory WHERE uid = ? ORDER BY name ASC').all(uid);

        return sendJson(res, 200, {
          ok: true,
          dashboard: {
            ok: true,
            today,
            license,
            appointments_today: apptsToday,
            appointments_completed_today: apptsCompletedToday,
            cash_today: { in_cents: cashToday.in_cents, out_cents: cashToday.out_cents, commission_cents: cashToday.comm_cents, net_cents: cashToday.in_cents - cashToday.out_cents },
            cash_month: { in_cents: cashMonth.in_cents, out_cents: cashMonth.out_cents, commission_cents: cashMonth.comm_cents, net_cents: cashMonth.in_cents - cashMonth.out_cents },
            pending_sales: pendingSales,
            total_clients: totalClients,
            low_stock_count: lowStockCount,
            commissions_by_barber: commissionsByBarber
          },
          barbers,
          services,
          clients,
          cancel_debts: cancelDebts,
          appointments,
          all_appointments: allAppointments,
          blocks,
          sales,
          cash: cashEntries,
          payouts,
          stock: stockItems,
          plans: PLANS_CATALOG
        });
      }

      // Dashboard Summary
      if (pathname === '/api/dashboard' && method === 'GET') {
        const today = nowIso().slice(0, 10);
        const monthPrefix = today.slice(0, 7);
        const apptsToday = db.prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status != 'cancelado'").get(uid, today).c;
        const apptsCompletedToday = db.prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status = 'concluido'").get(uid, today).c;
        const cashToday = db.prepare(
          `SELECT COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
                  COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
                  COALESCE(SUM(commission_cents), 0) AS comm_cents
           FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,10) = ?`
        ).get(uid, today);
        const cashMonth = db.prepare(
          `SELECT COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
                  COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
                  COALESCE(SUM(commission_cents), 0) AS comm_cents
           FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,7) = ?`
        ).get(uid, monthPrefix);
        const totalClients = db.prepare('SELECT COUNT(*) AS c FROM clients WHERE uid = ?').get(uid).c;
        const lowStockCount = db.prepare('SELECT COUNT(*) AS c FROM inventory WHERE uid = ? AND qty <= min_qty').get(uid).c;
        const pendingSales = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(total_cents), 0) AS total_cents FROM sales WHERE uid = ? AND payment_status = 'pendente'").get(uid);

        // Commissions per barber (INCLUDING soft-deleted barbers so nothing is ever lost!)
        const allBarbers = db.prepare('SELECT id, barber_code, name, commission_pct, active, deleted_at FROM barbers WHERE uid = ? ORDER BY active DESC, id ASC').all(uid);
        const commissionsByBarber = allBarbers.map((b) => ({ ...b, ...getBarberBalances(uid, b.id) }));

        return sendJson(res, 200, {
          ok: true,
          today,
          license,
          appointments_today: apptsToday,
          appointments_completed_today: apptsCompletedToday,
          cash_today: { in_cents: cashToday.in_cents, out_cents: cashToday.out_cents, commission_cents: cashToday.comm_cents, net_cents: cashToday.in_cents - cashToday.out_cents },
          cash_month: { in_cents: cashMonth.in_cents, out_cents: cashMonth.out_cents, commission_cents: cashMonth.comm_cents, net_cents: cashMonth.in_cents - cashMonth.out_cents },
          pending_sales: pendingSales,
          total_clients: totalClients,
          low_stock_count: lowStockCount,
          commissions_by_barber: commissionsByBarber
        });
      }

      // Demo Seed
      if (pathname === '/api/demo/seed' && method === 'POST') {
        if (!PC_DO_CRIADOR) return sendJson(res, 403, { error: 'SO_NO_PC_DO_CRIADOR' });
        const ts = nowIso();
        const barber = db.prepare('SELECT * FROM barbers WHERE uid = ? AND active = 1 ORDER BY id ASC LIMIT 1').get(uid);
        const service = db.prepare('SELECT * FROM services WHERE uid = ? ORDER BY id ASC LIMIT 1').get(uid);
        if (!barber || !service) return sendJson(res, 400, { error: 'Cadastre ao menos 1 barbeiro ativo e 1 serviço.' });
        const c1 = db.prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Carlos Eduardo', '11998765432', 'Degradê navalhado + barba baixa', 9, 9, ts);
        db.prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Rafael Souza', '11991234567', 'Social na tesoura', 4, 4, ts);
        const sched = `${ts.slice(0, 10)}T14:00`;
        if (!hasBarberConflict(uid, barber.id, parseIsoMs(sched), parseIsoMs(sched) + service.duration_min * 60000).conflict) {
          db.prepare(
            `INSERT INTO appointments (uid, barber_id, client_id, client_label, client_phone, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, notes, created_at)
             VALUES (?, ?, ?, 'Carlos Eduardo', '11998765432', ?, ?, ?, ?, ?, 'agendado', 'Cliente fidelidade (9/10)', ?)`
          ).run(uid, barber.id, Number(c1.lastInsertRowid), service.id, sched, service.duration_min, service.price_cents, barber.commission_pct, ts);
        }
        db.prepare('INSERT INTO inventory (uid, name, sku, barcode, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Pomada Modeladora Matte 150g', 'POM-150', '7891000100150', 4, 5, 1800, 4500, ts, ts);
        db.prepare('INSERT INTO inventory (uid, name, sku, barcode, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Óleo para Barba Premium 30ml', 'OLE-030', '7891000100030', 8, 3, 1500, 3800, ts, ts);
        return sendJson(res, 200, { ok: true, clients_added: 2, stock_added: 2 });
      }

      // Settings & Master PIN
      if (pathname === '/api/settings' && method === 'GET') {
        const s = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        return sendJson(res, 200, { ok: true, settings: { ...s, has_custom_admin_pin: Boolean(s && s.admin_pin_hash), admin_pin_hash: undefined } });
      }
      if (pathname === '/api/settings' && method === 'PUT') {
        const body = await readJsonBody(req);
        const cur = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        const shopName = cleanStr(body.shop_name || (cur && cur.shop_name) || user.shop_name, 100);
        const phone = cleanStr(body.phone ?? (cur && cur.phone), 30);
        const address = cleanStr(body.address ?? (cur && cur.address), 180);
        const pixKey = cleanStr(body.pix_key ?? (cur && cur.pix_key), 100);
        const pixMerchant = cleanStr(body.pix_merchant_name || shopName, 25);
        const pixCity = cleanStr(body.pix_city || 'BRASIL', 15);
        const loyaltyTarget = Math.max(1, Math.min(50, toInt(body.loyalty_target, 10)));
        const theme = VALID_THEMES.includes(body.theme) ? body.theme : (cur && cur.theme) || 'barber-gold';
        const brandColor = /^#[0-9a-fA-F]{6}$/.test(String(body.brand_highlight_color || '')) ? body.brand_highlight_color : (cur && cur.brand_highlight_color) || '#d4a64a';
        const ownerWa = cleanStr(body.owner_whatsapp ?? (cur && cur.owner_whatsapp), 30);
        const waWebhook = cleanStr(body.whatsapp_webhook_url ?? (cur && cur.whatsapp_webhook_url), 240);
        const waCloudToken = cleanStr(body.whatsapp_cloud_token ?? (cur && cur.whatsapp_cloud_token), 400);
        const waPhoneId = cleanStr(body.whatsapp_phone_id ?? (cur && cur.whatsapp_phone_id), 80);
        let logoData = cur ? cur.logo_data_url : '';
        if (typeof body.logo_data_url === 'string') {
          if (body.logo_data_url === '' || /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.logo_data_url)) {
            if (body.logo_data_url.length <= 260000) logoData = body.logo_data_url;
          }
        }
        const openHour = /^\d{2}:\d{2}$/.test(String(body.open_hour || '')) ? body.open_hour : (cur && cur.open_hour) || '09:00';
        const closeHour = /^\d{2}:\d{2}$/.test(String(body.close_hour || '')) ? body.close_hour : (cur && cur.close_hour) || '20:00';
        const publicSlug = cleanStr(body.public_slug || (cur && cur.public_slug) || slugifyShop(shopName, uid), 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || slugifyShop(shopName, uid);
        const amenitiesJson = Array.isArray(body.amenities) ? JSON.stringify(normalizeAmenities(JSON.stringify(body.amenities))) : (cur && cur.amenities_json) || JSON.stringify(DEFAULT_AMENITIES);
        const showUnavailAm = body.show_unavailable_amenities !== undefined ? (body.show_unavailable_amenities ? 1 : 0) : ((cur && cur.show_unavailable_amenities !== undefined) ? cur.show_unavailable_amenities : 1);
        const clientShowPrices = body.client_show_prices !== undefined ? (body.client_show_prices ? 1 : 0) : ((cur && cur.client_show_prices !== undefined) ? cur.client_show_prices : 1);
        const clientPrepay = body.client_prepay_enabled !== undefined ? (body.client_prepay_enabled ? 1 : 0) : ((cur && cur.client_prepay_enabled !== undefined) ? cur.client_prepay_enabled : 1);
        const ownerIsBarber = body.owner_is_barber !== undefined ? (body.owner_is_barber ? 1 : 0) : ((cur && cur.owner_is_barber !== undefined) ? cur.owner_is_barber : 1);
        const waGreeting = body.whatsapp_greeting_msg !== undefined ? cleanStr(body.whatsapp_greeting_msg, 500) : ((cur && cur.whatsapp_greeting_msg) || '');
        const profitBasis = body.profit_calc_basis === 'bruto' ? 'bruto' : (body.profit_calc_basis === 'liquido' ? 'liquido' : ((cur && cur.profit_calc_basis) || 'liquido'));
        const profitDeductComm = body.profit_deduct_commissions !== undefined ? (body.profit_deduct_commissions ? 1 : 0) : ((cur && cur.profit_deduct_commissions !== undefined) ? cur.profit_deduct_commissions : 1);
        const clientCanPickBarber = body.client_can_pick_barber !== undefined ? (body.client_can_pick_barber ? 1 : 0) : ((cur && cur.client_can_pick_barber !== undefined) ? cur.client_can_pick_barber : 1);
        const cardProvider = body.card_gateway_provider !== undefined ? cleanStr(body.card_gateway_provider, 40) : ((cur && cur.card_gateway_provider) || '');
        const rawCardUrl = body.card_checkout_url !== undefined ? cleanStr(body.card_checkout_url, 300) : ((cur && cur.card_checkout_url) || '');
        const cardUrl = rawCardUrl === '' || isSafePublicHttpsUrl(rawCardUrl) ? rawCardUrl : ((cur && cur.card_checkout_url) || '');
        const clientPrepayRequired = body.client_prepay_required !== undefined ? (body.client_prepay_required ? 1 : 0) : ((cur && cur.client_prepay_required) ? 1 : 0);
        const cancelNoticeHours = body.cancel_notice_hours !== undefined ? Math.max(1, Math.min(72, toInt(body.cancel_notice_hours, 5))) : ((cur && cur.cancel_notice_hours) || 5);
        const minAdvanceMin = body.min_advance_min !== undefined ? Math.max(5, Math.min(1440, toInt(body.min_advance_min, 30))) : Math.max(5, toInt(cur && cur.min_advance_min, 30));
        const prepayRuleMode = ['nenhum', 'todos', 'selecionados'].includes(body.prepay_rule_mode)
          ? body.prepay_rule_mode
          : (body.client_prepay_required !== undefined ? (clientPrepayRequired ? 'todos' : 'nenhum') : ((cur && cur.prepay_rule_mode) || (clientPrepayRequired ? 'todos' : 'nenhum')));
        const clientCanCancel = body.client_can_cancel !== undefined ? (body.client_can_cancel ? 1 : 0) : ((cur && cur.client_can_cancel !== undefined) ? cur.client_can_cancel : 1);
        const cancelDeadlineUnit = ['minutes', 'hours', 'days'].includes(body.cancel_deadline_unit) ? body.cancel_deadline_unit : ((cur && cur.cancel_deadline_unit) || 'hours');
        const rawCancelVal = body.cancel_deadline_value !== undefined ? toInt(body.cancel_deadline_value, 2) : toInt(cur && cur.cancel_deadline_value, 2);
        const cancelDeadlineValue = cancelDeadlineUnit === 'days'
          ? Math.max(1, Math.min(3, rawCancelVal))
          : (cancelDeadlineUnit === 'minutes' ? Math.max(30, Math.min(180, rawCancelVal)) : Math.max(1, Math.min(10, rawCancelVal)));
        const cancelFeeEnabled = body.cancel_fee_enabled !== undefined ? (body.cancel_fee_enabled ? 1 : 0) : ((cur && cur.cancel_fee_enabled) ? 1 : 0);
        const cancelFeeType = body.cancel_fee_type === 'percent' ? 'percent' : (body.cancel_fee_type === 'fixed' ? 'fixed' : ((cur && cur.cancel_fee_type) || 'fixed'));
        const cancelFeeCents = body.cancel_fee_cents !== undefined ? Math.max(0, toInt(body.cancel_fee_cents, 0)) : Math.max(0, toInt(cur && cur.cancel_fee_cents, 0));
        const cancelFeePct = body.cancel_fee_pct !== undefined ? Math.max(0, Math.min(100, toInt(body.cancel_fee_pct, 0))) : Math.max(0, Math.min(100, toInt(cur && cur.cancel_fee_pct, 0)));
        const cancelShowToClient = body.cancel_show_to_client !== undefined ? (body.cancel_show_to_client ? 1 : 0) : ((cur && cur.cancel_show_to_client === 0) ? 0 : 1);
        const allowBasicBooking = body.allow_basic_booking !== undefined ? (body.allow_basic_booking ? 1 : 0) : ((cur && cur.allow_basic_booking === 0) ? 0 : 1);
        const ts = nowIso();
        db.prepare(
          `UPDATE shop_settings SET shop_name=?, phone=?, address=?, pix_key=?, pix_merchant_name=?, pix_city=?, loyalty_target=?, theme=?, open_hour=?, close_hour=?, logo_data_url=?, brand_highlight_color=?, owner_whatsapp=?, whatsapp_webhook_url=?, whatsapp_cloud_token=?, whatsapp_phone_id=?, public_slug=?, amenities_json=?, show_unavailable_amenities=?, client_show_prices=?, client_prepay_enabled=?, client_prepay_required=?, cancel_notice_hours=?, min_advance_min=?, prepay_rule_mode=?, client_can_cancel=?, cancel_deadline_unit=?, cancel_deadline_value=?, cancel_fee_enabled=?, cancel_fee_type=?, cancel_fee_cents=?, cancel_fee_pct=?, cancel_show_to_client=?, allow_basic_booking=?, client_can_pick_barber=?, card_gateway_provider=?, card_checkout_url=?, owner_is_barber=?, whatsapp_greeting_msg=?, profit_calc_basis=?, profit_deduct_commissions=?, updated_at=? WHERE uid=?`
        ).run(shopName, phone, address, pixKey, pixMerchant, pixCity, loyaltyTarget, theme, openHour, closeHour, logoData, brandColor, ownerWa, waWebhook, waCloudToken, waPhoneId, publicSlug, amenitiesJson, showUnavailAm, clientShowPrices, clientPrepay, prepayRuleMode !== 'nenhum' ? 1 : 0, cancelNoticeHours, minAdvanceMin, prepayRuleMode, clientCanCancel, cancelDeadlineUnit, cancelDeadlineValue, cancelFeeEnabled, cancelFeeType, cancelFeeCents, cancelFeePct, cancelShowToClient, allowBasicBooking, clientCanPickBarber, cardProvider, cardUrl, ownerIsBarber, waGreeting, profitBasis, profitDeductComm, ts, uid);
        db.prepare('UPDATE users SET shop_name = ? WHERE id = ?').run(shopName, uid);
        if (ownerIsBarber) {
          const hasOwnerBarber = db.prepare('SELECT id FROM barbers WHERE uid = ? AND lower(name) = lower(?) AND active = 1').get(uid, user.name);
          if (!hasOwnerBarber) {
            const nextCode = String((db.prepare('SELECT COUNT(*) AS c FROM barbers WHERE uid = ?').get(uid).c || 0) + 1).padStart(2, '0');
            db.prepare('INSERT INTO barbers (uid, barber_code, name, specialty, phone, pix_key, commission_pct, pin_hash, portal_token, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 100, ?, ?, 1, ?)')
              .run(uid, nextCode, user.name, 'Dono & Barbeiro', phone, pixKey, hashSecret('1234'), crypto.randomBytes(16).toString('hex'), ts);
          }
        }
        const updated = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        return sendJson(res, 200, { ok: true, settings: { ...updated, has_custom_admin_pin: Boolean(updated.admin_pin_hash), admin_pin_hash: undefined } });
      }

      if (pathname === '/api/settings/reveal-access-code' && method === 'POST') {
        const body = await readJsonBody(req);
        const pwd = String(body.password || '');
        if (!pwd) return sendJson(res, 400, { error: 'Digite sua senha para visualizar o código.' });
        if (user.partner_id) {
          const pRow = db.prepare('SELECT id, role, password_hash FROM partners WHERE id = ? AND uid = ? AND active = 1').get(user.partner_id, uid);
          if (!pRow || !verifySecret(pwd, pRow.password_hash)) {
            return sendJson(res, 403, { error: 'Senha incorreta. Tente novamente.' });
          }
          const prefix = String(pRow.role || '').startsWith('subgerente') ? 'SUB' : (pRow.role === 'caixa' ? 'CXA' : 'SOC');
          return sendJson(res, 200, { ok: true, shop_access_code: `${prefix}-${String(pRow.id).padStart(4, '0')}`, label: 'Seu Código Único de Equipe' });
        }
        const uState = db.prepare('SELECT code_reveal_fails, code_reveal_locked FROM users WHERE id = ?').get(uid) || {};
        if (Number(uState.code_reveal_locked) === 1) {
          return sendJson(res, 423, {
            locked: true,
            error: 'Visualização bloqueada após 3 tentativas incorretas. Clique abaixo para receber seu código no e-mail cadastrado.'
          });
        }
        if (!verifySecret(pwd, user.password_hash)) {
          const nextFails = Number(uState.code_reveal_fails || 0) + 1;
          const locked = nextFails >= 3 ? 1 : 0;
          db.prepare('UPDATE users SET code_reveal_fails = ?, code_reveal_locked = ? WHERE id = ?').run(nextFails, locked, uid);
          if (locked) {
            return sendJson(res, 423, {
              locked: true,
              error: '3 tentativas incorretas! Por segurança, clique em "Enviar código para meu e-mail" para receber um novo acesso.'
            });
          }
          return sendJson(res, 403, { error: `Senha incorreta (${nextFails}/3 tentativas).` });
        }
        db.prepare('UPDATE users SET code_reveal_fails = 0, code_reveal_locked = 0 WHERE id = ?').run(uid);
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        let code = shopRow.shop_access_code || '';
        if (!code) {
          code = generateEasyShopCode();
          db.prepare('UPDATE shop_settings SET shop_access_code = ? WHERE uid = ?').run(code, uid);
        }
        return sendJson(res, 200, { ok: true, shop_access_code: code, label: 'Seu Código Único de Gerente' });
      }

      // --- PROFILE & ONBOARDING API (Personal + Barbershop + Plan-Tiered Pix Keys + Email Verification) ---
      if (pathname === '/api/profile' && method === 'GET') {
        const uRow = db.prepare('SELECT id, email, name, shop_name, plan, email_verified, google_linked, has_password, onboarding_completed, recovery_email, phone, recovery_phone, cpf, birth_date, onboarding_draft_json, code_reveal_locked FROM users WHERE id = ?').get(uid) || {};
        const sRow = db.prepare('SELECT shop_name, shop_access_code, address, maps_url, in_directory, geo_source, owner_whatsapp, phone, phone_is_pix, pix_key, extra_pix_keys_json, bank_account_info, card_checkout_url, whatsapp_greeting_msg, public_slug FROM shop_settings WHERE uid = ?').get(uid) || {};
        const planKey = String(uRow.plan || 'free').toLowerCase();
        const maxPix = planKey.includes('enterprise') || planKey.includes('master') ? 5 : (planKey.includes('pro') ? 3 : (planKey.includes('plus') ? 2 : 1));
        let extraPix = [];
        try { extraPix = JSON.parse(sRow.extra_pix_keys_json || '[]'); } catch {}
        let draft = {};
        try { draft = JSON.parse(uRow.onboarding_draft_json || '{}'); } catch {}
        // Shown by itself only while the sign-up is being finished, and only to the owner.
        const showInitialCode = Number(uRow.onboarding_completed) !== 1 && (!user.role || user.role === 'dono');
        return sendJson(res, 200, {
          ok: true,
          profile: {
            name: uRow.name || '',
            email: uRow.email || '',
            email_verified: Number(uRow.email_verified) === 1,
            google_linked: Number(uRow.google_linked) === 1,
            has_password: Number(uRow.has_password) !== 0,
            onboarding_completed: Number(uRow.onboarding_completed) === 1,
            shop_access_code: showInitialCode ? (sRow.shop_access_code || '') : '',
            recovery_email: uRow.recovery_email || '',
            phone: uRow.phone || '',
            recovery_phone: uRow.recovery_phone || '',
            cpf: uRow.cpf || '',
            birth_date: uRow.birth_date || '',
            code_reveal_locked: Number(uRow.code_reveal_locked) === 1,
            plan: uRow.plan || 'free',
            max_pix_keys: maxPix,
            shop_name: sRow.shop_name || uRow.shop_name || '',
            address: sRow.address || '',
            maps_url: sRow.maps_url || '',
            owner_whatsapp: sRow.owner_whatsapp || sRow.phone || '',
            phone_is_pix: Number(sRow.phone_is_pix) === 1,
            pix_key: sRow.pix_key || '',
            extra_pix_keys: Array.isArray(extraPix) ? extraPix : [],
            bank_account_info: sRow.bank_account_info || '',
            card_checkout_url: sRow.card_checkout_url || '',
            whatsapp_greeting_msg: sRow.whatsapp_greeting_msg || '',
            public_slug: sRow.public_slug || '',
            in_directory: Number(sRow.in_directory) !== 0,
            has_position: sRow.geo_source === 'aparelho',
            draft
          }
        });
      }

      if (pathname === '/api/profile/draft' && method === 'PUT') {
        const body = await readJsonBody(req);
        const draftJson = JSON.stringify(body || {}).slice(0, 8000);
        db.prepare('UPDATE users SET onboarding_draft_json = ? WHERE id = ?').run(draftJson, uid);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/profile' && method === 'PUT') {
        const body = await readJsonBody(req);
        const uRow = db.prepare('SELECT plan, name, google_linked, has_password, onboarding_completed, password_hash FROM users WHERE id = ?').get(uid) || {};
        const name = cleanStr(body.name || uRow.name || '', 80);
        const shopName = cleanStr(body.shop_name || '', 100);
        const phone = cleanStr(body.phone || '', 30);
        const recoveryEmail = cleanStr(body.recovery_email || '', 120).toLowerCase();
        const recoveryPhone = cleanStr(body.recovery_phone || '', 30);
        const cpf = cleanStr(body.cpf || '', 20);
        const birthDate = cleanStr(body.birth_date || '', 16);
        const address = cleanStr(body.address || '', 220);
        const mapsUrl = cleanStr(body.maps_url || '', 300);
        const ownerWa = cleanStr(body.owner_whatsapp || phone, 30);
        const phoneIsPix = body.phone_is_pix ? 1 : 0;
        const pixKey = cleanStr(body.pix_key || (phoneIsPix ? ownerWa : ''), 120);
        const planKey = String(uRow.plan || 'free').toLowerCase();
        const maxPix = planKey.includes('enterprise') || planKey.includes('master') ? 5 : (planKey.includes('pro') ? 3 : (planKey.includes('plus') ? 2 : 1));
        const extraPix = (Array.isArray(body.extra_pix_keys) ? body.extra_pix_keys : [])
          .map((k) => cleanStr(k, 120)).filter(Boolean).slice(0, Math.max(0, maxPix - 1));
        const bankInfo = cleanStr(body.bank_account_info || '', 200);
        const cardUrl = cleanStr(body.card_checkout_url || '', 300);
        const waGreeting = cleanStr(body.whatsapp_greeting_msg || '', 400);
        if (!name) return sendJson(res, 400, { error: 'Informe seu nome completo.' });
        if (!shopName) return sendJson(res, 400, { error: 'Informe o nome da sua barbearia.' });
        if (recoveryEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(recoveryEmail)) {
          return sendJson(res, 400, { error: 'O e-mail de recuperação informado é inválido.' });
        }
        const newPassword = String(body.new_password || '');
        if (Number(uRow.has_password) === 0 && Number(uRow.onboarding_completed) !== 1 && newPassword.length < 6) return sendJson(res, 400, { error: 'Crie uma senha com pelo menos 6 letras ou números.', needs_password: true });
        if (newPassword) {
          if (newPassword.length < 6) return sendJson(res, 400, { error: 'A senha precisa ter pelo menos 6 letras ou números.' });
          // Who already has a password proves it before changing.
          if (Number(uRow.has_password) !== 0 && !verifySecret(String(body.current_password || ''), uRow.password_hash)) return sendJson(res, 403, { error: 'Para trocar a senha, digite a senha atual.' });
          db.prepare('UPDATE users SET password_hash = ?, has_password = 1 WHERE id = ?').run(hashSecret(newPassword), uid);
        }
        db.prepare("UPDATE users SET name = ?, shop_name = ?, phone = ?, recovery_email = ?, recovery_phone = ?, cpf = ?, birth_date = ?, onboarding_completed = 1, onboarding_draft_json = '{}' WHERE id = ?")
          .run(name, shopName, phone, recoveryEmail, recoveryPhone, cpf, birthDate, uid);
        // The first real shop name also gives the booking page its address; the old one keeps working by its number.
        const slugRow = db.prepare('SELECT public_slug FROM shop_settings WHERE uid = ?').get(uid);
        if (slugRow && /^minha-barbearia(-\d+)?$/.test(slugRow.public_slug || '')) {
          db.prepare('UPDATE shop_settings SET public_slug = ? WHERE uid = ?').run(slugifyShop(shopName, uid), uid);
        }
        db.prepare('UPDATE shop_settings SET shop_name = ?, address = ?, maps_url = ?, owner_whatsapp = ?, phone = ?, phone_is_pix = ?, pix_key = ?, extra_pix_keys_json = ?, bank_account_info = ?, card_checkout_url = ?, whatsapp_greeting_msg = ?, updated_at = ? WHERE uid = ?')
          .run(shopName, address, mapsUrl, ownerWa, ownerWa, phoneIsPix, pixKey, JSON.stringify(extraPix), bankInfo, cardUrl, waGreeting, nowIso(), uid);
        if (body.in_directory !== undefined) db.prepare('UPDATE shop_settings SET in_directory = ? WHERE uid = ?').run(body.in_directory ? 1 : 0, uid);
        const pos = body.position && typeof body.position === 'object' ? body.position : null;
        if (pos && finder.validPoint(Number(pos.lat), Number(pos.lng))) db.prepare("UPDATE shop_settings SET lat = ?, lng = ?, geo_source = 'aparelho' WHERE uid = ?").run(Number(pos.lat), Number(pos.lng), uid);
        // A new password closes the other sessions; this one continues.
        return sendJson(res, 200, { ok: true, message: '✅ Perfil e dados da barbearia salvos com sucesso!' }, newPassword ? { 'Set-Cookie': createOwnerSession(uid, req, user.partner_id || null) } : {});
      }

      if (pathname === '/api/profile/email-my-code' && method === 'POST') {
        const uRow = db.prepare('SELECT id, email, name, shop_name FROM users WHERE id = ?').get(uid);
        if (!uRow) return sendJson(res, 404, { error: 'Conta não encontrada.' });
        const shopRow = db.prepare('SELECT shop_access_code, shop_name FROM shop_settings WHERE uid = ?').get(uid) || {};
        const code = shopRow.shop_access_code || generateEasyShopCode();
        const verifyToken = crypto.randomBytes(32).toString('hex');
        db.prepare('UPDATE users SET email_verify_token = ?, code_reveal_fails = 0, code_reveal_locked = 0 WHERE id = ?').run(verifyToken, uid);
        const proto = String(req.headers['x-forwarded-proto'] || (process.env.VERCEL === '1' ? 'https' : 'http')).split(',')[0].trim();
        const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
        const verifyUrl = `${proto}://${hostHdr}/api/auth/verify-email?token=${verifyToken}`;
        const mailRes = await sendWelcomeVerificationEmail(uRow.email, uRow.name, shopRow.shop_name || uRow.shop_name, code, verifyUrl);
        if (!mailRes.ok) return sendJson(res, 429, { error: 'Aguarde 1 a 2 minutos antes de solicitar um novo envio (confira Caixa de Entrada e Spam).' });
        return sendJson(res, 200, { ok: true, message: `📧 E-mail enviado para ${uRow.email}! Confira sua Caixa de Entrada e a pasta de Spam.` });
      }

      if (pathname === '/api/profile/change-email' && method === 'POST') {
        const body = await readJsonBody(req);
        const newEmail = cleanStr(body.new_email || '', 120).trim().toLowerCase();
        const pwd = String(body.password || '');
        const reqCode = cleanStr(body.access_code || '', 30).toUpperCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(newEmail)) return sendJson(res, 400, { error: 'Este novo e-mail é inválido.' });
        const shopRow = db.prepare('SELECT shop_access_code, shop_name FROM shop_settings WHERE uid = ?').get(uid) || {};
        if (!reqCode || reqCode !== String(shopRow.shop_access_code || '').toUpperCase() || !verifySecret(pwd, user.password_hash)) {
          return sendJson(res, 403, { error: 'Para alterar o e-mail, informe corretamente sua senha e seu Código Único de Gerente.' });
        }
        if (db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ?').get(newEmail, uid)) {
          return sendJson(res, 409, { error: 'Este e-mail já está vinculado a outra conta.' });
        }
        const verifyToken = crypto.randomBytes(32).toString('hex');
        const proto = String(req.headers['x-forwarded-proto'] || (process.env.VERCEL === '1' ? 'https' : 'http')).split(',')[0].trim();
        const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
        const verifyUrl = `${proto}://${hostHdr}/api/auth/verify-email?token=${verifyToken}`;
        const sentNew = await sendWelcomeVerificationEmail(newEmail, user.name, shopRow.shop_name || user.shop_name, shopRow.shop_access_code || '', verifyUrl);
        if (!sentNew.ok) return sendJson(res, 503, { error: 'Não conseguimos enviar o código para o novo e-mail. Nada foi alterado. Tente mais tarde.' });
        db.prepare('UPDATE users SET email = ?, email_verified = 0, email_proved = 0, email_verify_token = ?, email_verify_sent_at = ?, email_verify_attempts = 0, email_verify_provider = ? WHERE id = ?')
          .run(newEmail, verifyToken, nowIso(), sentNew.provider, uid);
        return sendJson(res, 200, { ok: true, message: `E-mail trocado para ${newEmail}. Enviamos um código para ele; digite quando entrar de novo.` });
      }

      if (pathname === '/api/clients/prepay-all' && method === 'POST') {
        const body = await readJsonBody(req);
        const requireAll = body.require_all !== false;
        db.prepare('UPDATE clients SET allow_booking_without_prepay = ? WHERE uid = ?').run(requireAll ? 0 : 1, uid);
        db.prepare('UPDATE shop_settings SET prepay_rule_mode = ?, client_prepay_required = ?, updated_at = ? WHERE uid = ?').run(requireAll ? 'todos' : 'nenhum', requireAll ? 1 : 0, nowIso(), uid);
        return sendJson(res, 200, { ok: true, message: requireAll ? '✅ Pagamento antecipado ativado para todos os clientes!' : '✅ Exigência geral de pré-pagamento removida.' });
      }

      const clientProfileMatch = pathname.match(/^\/api\/clients\/(\d+)\/profile$/);
      if (clientProfileMatch && method === 'PUT') {
        const cid = Number(clientProfileMatch[1]);
        const existingCli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(cid, uid);
        if (!existingCli) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        const body = await readJsonBody(req);
        const phone = cleanStr(body.phone ?? existingCli.phone, 30);
        const phone2 = cleanStr(body.phone2 ?? existingCli.phone2 ?? '', 30);
        const notes = cleanStr(body.notes ?? existingCli.notes ?? '', 300);
        const cpf = cleanStr(body.cpf ?? existingCli.cpf ?? '', 20);
        const birthday = existingCli.birthday ? existingCli.birthday : cleanStr(body.birthday || '', 16);
        const avatar = typeof body.avatar_data_url === 'string' && body.avatar_data_url.startsWith('data:image/')
          ? body.avatar_data_url.slice(0, 180000)
          : (existingCli.avatar_data_url || '');
        db.prepare('UPDATE clients SET phone = ?, phone2 = ?, notes = ?, cpf = ?, birthday = ?, avatar_data_url = ? WHERE id = ? AND uid = ?')
          .run(phone, phone2, notes, cpf, birthday, avatar, cid, uid);
        return sendJson(res, 200, { ok: true, client: db.prepare('SELECT * FROM clients WHERE id = ?').get(cid) });
      }

      if (pathname === '/api/settings/admin-pin' && method === 'PUT') {
        if (user.role && user.role !== 'dono') {
          return sendJson(res, 403, { error: 'Apenas o Dono / Gerente Principal pode alterar a Senha Mestra.' });
        }
        const body = await readJsonBody(req);
        const reqCode = cleanStr(body.access_code || '', 30).toUpperCase();
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        if (!reqCode || !shopRow.shop_access_code || reqCode !== shopRow.shop_access_code.toUpperCase()) {
          return sendJson(res, 403, { error: 'Informe seu Código Único de Gerente corretamente junto com sua senha para alterar a Senha Mestra.' });
        }
        if (!verifyAdminPin(user, body.current_pin) && !verifySecret(String(body.current_pin || ''), user.password_hash)) {
          return sendJson(res, 403, { error: 'Senha de gerente incorreta.' });
        }
        const newPin = String(body.new_pin || '');
        if (newPin.length < 4 || newPin.length > 32) return sendJson(res, 400, { error: 'A Senha Mestra deve ter entre 4 e 32 caracteres.' });
        db.prepare('UPDATE shop_settings SET admin_pin_hash = ?, updated_at = ? WHERE uid = ?').run(hashSecret(newPin), nowIso(), uid);
        logAudit(uid, user.email, 'SET_ADMIN_PIN', 'settings', uid, 'Senha Mestra atualizada');
        return sendJson(res, 200, { ok: true });
      }

      // --- BARBERS CRUD (Code, PIN, QR Portal, Immutable Soft-Delete, Printable Statement) ---
      if (pathname === '/api/barbers' && method === 'GET') {
        const rows = db.prepare('SELECT id, uid, barber_code, name, specialty, phone, email, cpf, pix_key, commission_pct, portal_token, active, deleted_at, created_at FROM barbers WHERE uid = ? ORDER BY active DESC, id ASC').all(uid);
        const enriched = rows.map((b) => ({ ...b, ...getBarberBalances(uid, b.id) }));
        return sendJson(res, 200, { ok: true, barbers: enriched });
      }

      if (pathname === '/api/barbers' && method === 'POST') {
        const activeCount = db.prepare('SELECT COUNT(*) AS c FROM barbers WHERE uid = ? AND active = 1').get(uid).c;
        if (activeCount >= license.limits.max_barbers) {
          return sendJson(res, 403, { error: `Limite do plano atual atingido (${license.limits.max_barbers} barbeiro(s)). Faça upgrade para adicionar mais barbeiros.` });
        }
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Nome do barbeiro é obrigatório.' });
        const nextNum = db.prepare('SELECT COUNT(*) AS c FROM barbers WHERE uid = ?').get(uid).c + 1;
        const code = cleanStr(body.barber_code || String(nextNum).padStart(2, '0'), 20).toUpperCase();
        if (db.prepare('SELECT id FROM barbers WHERE uid = ? AND UPPER(barber_code) = ? AND active = 1').get(uid, code)) {
          return sendJson(res, 409, { error: `Código particular "${code}" já está em uso por outro barbeiro ativo.` });
        }
        const pin = String(body.pin || '1234');
        if (pin.length < 4) return sendJson(res, 400, { error: 'A senha do barbeiro deve ter no mínimo 4 caracteres.' });
        const comm = Math.max(0, Math.min(100, toInt(body.commission_pct, 50)));
        const portalToken = crypto.randomBytes(16).toString('hex');
        const info = db
          .prepare('INSERT INTO barbers (uid, barber_code, name, specialty, phone, email, cpf, pix_key, commission_pct, pin_hash, portal_token, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
          .run(uid, code, name, cleanStr(body.specialty || 'Corte e Barba', 100), cleanStr(body.phone, 30), cleanStr(body.email || '', 120).toLowerCase(), cleanStr(body.cpf || '', 20), cleanStr(body.pix_key, 100), comm, hashSecret(pin), portalToken, nowIso());
        const b = db.prepare('SELECT id, uid, barber_code, name, specialty, phone, email, cpf, pix_key, commission_pct, portal_token, active, deleted_at, created_at FROM barbers WHERE id = ?').get(Number(info.lastInsertRowid));
        return sendJson(res, 201, { ok: true, barber: b });
      }

      const barberIdMatch = pathname.match(/^\/api\/barbers\/(\d+)$/);
      if (barberIdMatch && method === 'PUT') {
        const id = Number(barberIdMatch[1]);
        const cur = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(id, uid);
        if (!cur) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        const body = await readJsonBody(req);
        const name = cleanStr(body.name || cur.name, 80);
        const code = cleanStr(body.barber_code || cur.barber_code, 20).toUpperCase();
        const clash = db.prepare('SELECT id FROM barbers WHERE uid = ? AND UPPER(barber_code) = ? AND active = 1 AND id != ?').get(uid, code, id);
        if (clash) return sendJson(res, 409, { error: `Código "${code}" já usado por outro barbeiro.` });
        const comm = Math.max(0, Math.min(100, toInt(body.commission_pct ?? cur.commission_pct, cur.commission_pct)));
        const pinHash = body.pin && String(body.pin).length >= 4 ? hashSecret(String(body.pin)) : cur.pin_hash;
        const emailVal = body.email !== undefined ? cleanStr(body.email, 120).toLowerCase() : (cur.email || '');
        const cpfVal = body.cpf !== undefined ? cleanStr(body.cpf, 20) : (cur.cpf || '');
        db.prepare('UPDATE barbers SET barber_code=?, name=?, specialty=?, phone=?, email=?, cpf=?, pix_key=?, commission_pct=?, pin_hash=? WHERE id=? AND uid=?')
          .run(code, name, cleanStr(body.specialty ?? cur.specialty, 100), cleanStr(body.phone ?? cur.phone, 30), emailVal, cpfVal, cleanStr(body.pix_key ?? cur.pix_key, 100), comm, pinHash, id, uid);
        logAudit(uid, user.email, 'EDIT_BARBER', 'barber', id, `code=${code}, comm=${comm}%`);
        const updated = db.prepare('SELECT id, uid, barber_code, name, specialty, phone, email, cpf, pix_key, commission_pct, portal_token, active, deleted_at, created_at FROM barbers WHERE id = ?').get(id);
        return sendJson(res, 200, { ok: true, barber: updated });
      }

      // Soft-delete IMMUTABLE (requires Master PIN, preserves all history & commissions!)
      if (barberIdMatch && method === 'DELETE') {
        const id = Number(barberIdMatch[1]);
        const body = await readJsonBody(req);
        if (!verifyAdminPin(user, body.admin_pin)) {
          return sendJson(res, 403, { error: 'Senha Mestra obrigatória para desativar/excluir barbeiro.' });
        }
        const cur = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(id, uid);
        if (!cur) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        const ts = nowIso();
        db.prepare('UPDATE barbers SET active = 0, deleted_at = ? WHERE id = ? AND uid = ?').run(ts, id, uid);
        db.prepare('DELETE FROM barber_sessions WHERE barber_id = ? AND uid = ?').run(id, uid);
        logAudit(uid, user.email, 'SOFT_DELETE_BARBER', 'barber', id, `${cur.name} (${cur.barber_code}) desativado; histórico preservado.`);
        return sendJson(res, 200, { ok: true, soft_deleted: true, history_preserved: true, deleted_at: ts });
      }

      const barberQrMatch = pathname.match(/^\/api\/barbers\/(\d+)\/qr$/);
      if (barberQrMatch && method === 'GET') {
        const id = Number(barberQrMatch[1]);
        const b = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(id, uid);
        if (!b) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        let tok = b.portal_token;
        if (!tok) {
          tok = crypto.randomBytes(16).toString('hex');
          db.prepare('UPDATE barbers SET portal_token = ? WHERE id = ?').run(tok, id);
        }
        const proto = req.headers['x-forwarded-proto'] || 'http';
        const portalUrl = `${proto}://${req.headers.host || `127.0.0.1:${PORT}`}/barber?token=${tok}`;
        return sendJson(res, 200, {
          ok: true,
          barber: { id: b.id, name: b.name, barber_code: b.barber_code, commission_pct: b.commission_pct, active: Boolean(b.active) },
          portal_url: portalUrl,
          portal_token: tok,
          qr_svg: generateQrSvg(portalUrl, 230)
        });
      }

      const barberStmtMatch = pathname.match(/^\/api\/barbers\/(\d+)\/statement$/);
      if (barberStmtMatch && method === 'GET') {
        const id = Number(barberStmtMatch[1]);
        const b = db.prepare('SELECT id, barber_code, name, commission_pct, active, deleted_at, created_at FROM barbers WHERE id = ? AND uid = ?').get(id, uid);
        if (!b) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        const balances = getBarberBalances(uid, id);
        const sales = db.prepare('SELECT * FROM sales WHERE uid = ? AND barber_id = ? ORDER BY id DESC').all(uid, id);
        const payouts = db.prepare('SELECT * FROM commission_payouts WHERE uid = ? AND barber_id = ? ORDER BY id DESC').all(uid, id);
        return sendJson(res, 200, { ok: true, shop_name: user.shop_name, barber: b, balances, sales, payouts });
      }

      // --- COMMISSION PAYOUT TICKET CONFIRMATION (Owner scans Barber's 3-min QR / enters 6-digit code) ---
      if (pathname === '/api/payout-tickets/confirm' && method === 'POST') {
        const body = await readJsonBody(req);
        const codeOrToken = cleanStr(body.code || body.token, 80);
        const paymentMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : 'pix';
        if (!codeOrToken) return sendJson(res, 400, { error: 'Informe o código de 6 dígitos ou escaneie o QR Code do barbeiro.' });

        db.exec('BEGIN IMMEDIATE');
        try {
          const ticket = db
            .prepare("SELECT * FROM commission_payout_tickets WHERE uid = ? AND (ticket_code = ? OR token = ?) AND status = 'pendente' ORDER BY id DESC LIMIT 1")
            .get(uid, codeOrToken, codeOrToken);
          if (!ticket) {
            db.exec('ROLLBACK');
            return sendJson(res, 404, { error: 'Ticket de baixa não encontrado ou já utilizado.' });
          }
          if (Date.now() > ticket.expires_at) {
            db.prepare("UPDATE commission_payout_tickets SET status = 'expirado' WHERE id = ?").run(ticket.id);
            db.exec('COMMIT');
            return sendJson(res, 410, { error: 'QR Code expirado (validade de 3 minutos encerrada). Peça ao barbeiro para gerar um novo.' });
          }
          const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(ticket.barber_id, uid);
          const ts = nowIso();
          const receiptHash = crypto
            .createHash('sha256')
            .update(`${uid}|${ticket.barber_id}|${ticket.id}|${ticket.amount_cents}|${paymentMethod}|${ts}`)
            .digest('hex')
            .slice(0, 24)
            .toUpperCase();

          db.prepare("UPDATE commission_payout_tickets SET status = 'confirmado', payment_method = ?, confirmed_at = ?, receipt_hash = ? WHERE id = ?")
            .run(paymentMethod, ts, receiptHash, ticket.id);

          const payoutInfo = db
            .prepare(
              `INSERT INTO commission_payouts (uid, barber_id, barber_name, ticket_id, payout_type, amount_cents, payment_method, receipt_hash, paid_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(uid, ticket.barber_id, barber ? barber.name : 'Barbeiro', ticket.id, ticket.payout_type, ticket.amount_cents, paymentMethod, receiptHash, ts, ts);

          db.prepare(
            `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, barber_id, commission_cents, occurred_at, created_at)
             VALUES (?, 'saida', 'comissao', ?, ?, ?, ?, 0, ?, ?)`
          ).run(uid, `Pagamento Comissão (${ticket.payout_type.toUpperCase()}) — ${barber ? barber.name : ''} [Recibo ${receiptHash}]`, ticket.amount_cents, paymentMethod, ticket.barber_id, ts, ts);

          db.exec('COMMIT');
          logAudit(uid, user.email, 'CONFIRM_COMMISSION_PAYOUT', 'payout', payoutInfo.lastInsertRowid, `barber=${barber ? barber.name : ''}, amount=${ticket.amount_cents}, receipt=${receiptHash}`);
          return sendJson(res, 200, {
            ok: true,
            payout: db.prepare('SELECT * FROM commission_payouts WHERE id = ?').get(Number(payoutInfo.lastInsertRowid))
          });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }

      if (pathname === '/api/payouts' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM commission_payouts WHERE uid = ? ORDER BY id DESC LIMIT 100').all(uid);
        return sendJson(res, 200, { ok: true, payouts: rows });
      }

      // --- MULTI-ITEM SALES / COMANDA (/api/sales) ---
      if (pathname === '/api/sales' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM sales WHERE uid = ? ORDER BY id DESC LIMIT 100').all(uid);
        const getItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?');
        return sendJson(res, 200, { ok: true, sales: rows.map((s) => ({ ...s, items: getItems.all(s.id) })) });
      }

      if (pathname === '/api/sales' && method === 'POST') {
        const body = await readJsonBody(req);
        // Resolve barber by barber_id OR barber_code
        let barber = null;
        if (body.barber_id) {
          barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ? AND active = 1').get(toInt(body.barber_id), uid);
        } else if (body.barber_code) {
          barber = db.prepare('SELECT * FROM barbers WHERE UPPER(barber_code) = UPPER(?) AND uid = ? AND active = 1').get(cleanStr(body.barber_code, 20), uid);
        }
        if (!barber) return sendJson(res, 404, { error: 'Barbeiro ativo não encontrado (informe o código particular ou selecione o barbeiro).' });

        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length) return sendJson(res, 400, { error: 'Inclua ao menos 1 serviço ou produto na comanda.' });

        // Check monthly cash cap for Free plan
        const monthPrefix = nowIso().slice(0, 7);
        const curMonthIn = db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS c FROM cash_entries WHERE uid = ? AND type='entrada' AND substr(occurred_at,1,7)=?").get(uid, monthPrefix).c;

        db.exec('BEGIN IMMEDIATE');
        try {
          let totalCents = 0;
          const resolvedItems = [];
          for (const it of rawItems) {
            const qty = Math.max(1, Math.min(50, toInt(it.qty, 1)));
            if (it.item_type === 'product') {
              const rid = toInt(it.ref_id, 0);
              if (rid <= 0) {
                const unit = Math.max(0, toInt(it.unit_cents, 0));
                const sub = unit * qty;
                totalCents += sub;
                resolvedItems.push({ item_type: 'product', ref_id: 0, item_code: 'OUTROS', name: cleanStr(it.name || 'Outros (Produto)', 100), qty, unit_cents: unit, subtotal_cents: sub });
              } else {
                const prod = db.prepare('SELECT * FROM inventory WHERE id = ? AND uid = ?').get(rid, uid);
                if (!prod) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Produto do estoque não encontrado.' }); }
                if (prod.qty < qty) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: `Estoque insuficiente para ${prod.name} (atual: ${prod.qty}).` }); }
                const unit = prod.sale_cents > 0 ? prod.sale_cents : toInt(it.unit_cents, 0);
                const sub = unit * qty;
                totalCents += sub;
                resolvedItems.push({ item_type: 'product', ref_id: prod.id, item_code: prod.barcode || prod.sku || `P${prod.id}`, name: prod.name, qty, unit_cents: unit, subtotal_cents: sub });
                const nextQty = prod.qty - qty;
                const ts = nowIso();
                db.prepare('UPDATE inventory SET qty = ?, updated_at = ? WHERE id = ?').run(nextQty, ts, prod.id);
                db.prepare('INSERT INTO inventory_movements (uid, item_id, delta, reason, qty_after, created_at) VALUES (?, ?, ?, ?, ?, ?)')
                  .run(uid, prod.id, -qty, `Venda comanda (Barbeiro ${barber.barber_code})`, nextQty, ts);
              }
            } else {
              const rid = toInt(it.ref_id, 0);
              if (rid <= 0) {
                const unit = Math.max(0, toInt(it.unit_cents, 0));
                const sub = unit * qty;
                totalCents += sub;
                resolvedItems.push({ item_type: 'service', ref_id: 0, item_code: 'OUTROS', name: cleanStr(it.name || 'Outros (Serviço)', 100), qty, unit_cents: unit, subtotal_cents: sub });
              } else {
                const svc = db.prepare('SELECT * FROM services WHERE id = ? AND uid = ?').get(rid, uid);
                if (!svc) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Serviço não encontrado.' }); }
                const sub = svc.price_cents * qty;
                totalCents += sub;
                resolvedItems.push({ item_type: 'service', ref_id: svc.id, item_code: String(svc.code_num), name: svc.name, qty, unit_cents: svc.price_cents, subtotal_cents: sub });
              }
            }
          }

          const discountCents = Math.min(totalCents, Math.max(0, toInt(body.discount_cents, 0)));
          totalCents = Math.max(0, totalCents - discountCents);

          if (curMonthIn + totalCents > license.limits.monthly_cash_limit_cents) {
            db.exec('ROLLBACK');
            return sendJson(res, 403, { error: `Limite mensal de caixa do plano Free (R$ ${(license.limits.monthly_cash_limit_cents / 100).toFixed(2)}) atingido. Faça upgrade para continuar lançando.` });
          }

          let clientId = null;
          let clientLabel = cleanStr(body.client_label || 'Cliente 01', 80);
          let clientPhone = cleanStr(body.client_phone, 30);
          if (body.client_id) {
            const cli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(toInt(body.client_id), uid);
            if (cli) {
              clientId = cli.id;
              clientLabel = cli.name;
              clientPhone = cli.phone;
            }
          }

          // Se o desconto zerou a comanda (100% OFF), marca automaticamente como PAGO (sem saldo devedor R$ 0,00)
          const payStatus = totalCents === 0 ? 'pago' : (body.payment_status === 'pendente' ? 'pendente' : 'pago');
          const payMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : 'pix';
          const payNotes = cleanStr(body.paid_note || body.payment_notes || `Conta atrasada/fiado quitada em ${new Date().toLocaleString('pt-BR')} via ${payMethod}`, 160);
          const notes = cleanStr(body.notes, 200);
          const commissionCents = Math.round((totalCents * barber.commission_pct) / 100);
          const ts = nowIso();
          let dueDate = cleanStr(body.due_date || '', 40);
          if (payStatus === 'pendente' && !dueDate) {
            dueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          }

          const saleInfo = db
            .prepare(
              `INSERT INTO sales (uid, barber_id, barber_code, barber_name, client_id, client_label, client_phone, total_cents, commission_pct, commission_cents, payment_status, payment_method, payment_notes, notes, due_date, created_at, paid_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(uid, barber.id, barber.barber_code, barber.name, clientId, clientLabel, clientPhone, totalCents, barber.commission_pct, commissionCents, payStatus, payMethod, payNotes, notes, dueDate, ts, payStatus === 'pago' ? ts : null, ts);
          const saleId = Number(saleInfo.lastInsertRowid);

          const insItem = db.prepare('INSERT INTO sale_items (sale_id, item_type, ref_id, item_code, name, qty, unit_cents, subtotal_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
          for (const ri of resolvedItems) insItem.run(saleId, ri.item_type, ri.ref_id, ri.item_code, ri.name, ri.qty, ri.unit_cents, ri.subtotal_cents);

          if (payStatus === 'pago') {
            const summaryDesc = `${resolvedItems.map((i) => `${i.qty}x ${i.name}`).join(' + ')} — ${clientLabel}`;
            db.prepare(
              `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, barber_id, commission_cents, sale_id, occurred_at, created_at)
               VALUES (?, 'entrada', 'venda', ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(uid, summaryDesc.slice(0, 160), totalCents, payMethod, barber.id, commissionCents, saleId, ts, ts);
          }

          if (clientId) {
            db.prepare('UPDATE clients SET loyalty_points = loyalty_points + 1, total_visits = total_visits + 1 WHERE id = ? AND uid = ?').run(clientId, uid);
          }

          db.exec('COMMIT');
          const created = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
          return sendJson(res, 201, { ok: true, sale: { ...created, items: resolvedItems } });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }

      const salePayMatch = pathname.match(/^\/api\/sales\/(\d+)\/pay$/);
      if (salePayMatch && method === 'POST') {
        const saleId = Number(salePayMatch[1]);
        const body = await readJsonBody(req);
        const payMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : 'pix';
        const payNotes = cleanStr(body.paid_note || body.payment_notes || `Conta atrasada/fiado quitada em ${new Date().toLocaleString('pt-BR')} via ${payMethod}`, 160);
        const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND uid = ?').get(saleId, uid);
        if (!sale) return sendJson(res, 404, { error: 'Venda não encontrada.' });
        if (sale.payment_status === 'pago') return sendJson(res, 409, { error: 'Esta venda já foi paga.' });
        const ts = nowIso();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare("UPDATE sales SET payment_status='pago', payment_method=?, payment_notes=?, paid_at=?, updated_at=? WHERE id=? AND uid=?")
            .run(payMethod, payNotes, ts, ts, saleId, uid);
          db.prepare(
            `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, barber_id, commission_cents, sale_id, occurred_at, created_at)
             VALUES (?, 'entrada', 'quitacao_pendente', ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(uid, `Quitação pendente #${saleId} — ${sale.client_label}`, sale.total_cents, payMethod, sale.barber_id, sale.commission_cents, saleId, ts, ts);
          db.exec('COMMIT');
          return sendJson(res, 200, { ok: true, sale: db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }

      const saleIdMatch = pathname.match(/^\/api\/sales\/(\d+)$/);
      if (saleIdMatch && method === 'PUT') {
        const saleId = Number(saleIdMatch[1]);
        const body = await readJsonBody(req);
        if (!verifyAdminPin(user, body.admin_pin)) return sendJson(res, 403, { error: 'Senha Mestra obrigatória para editar venda.' });
        const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND uid = ?').get(saleId, uid);
        if (!sale) return sendJson(res, 404, { error: 'Venda não encontrada.' });
        const nextLabel = cleanStr(body.client_label || sale.client_label, 80);
        const nextNotes = cleanStr(body.notes ?? sale.notes, 200);
        const nextMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : sale.payment_method;
        db.prepare('UPDATE sales SET client_label=?, notes=?, payment_method=?, updated_at=? WHERE id=? AND uid=?')
          .run(nextLabel, nextNotes, nextMethod, nowIso(), saleId, uid);
        logAudit(uid, user.email, 'EDIT_SALE', 'sale', saleId, `client=${nextLabel}, method=${nextMethod}`);
        return sendJson(res, 200, { ok: true, sale: db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) });
      }

      // --- BLOCKS ---
      if (pathname === '/api/blocks' && method === 'GET') {
        const rows = db.prepare('SELECT bl.*, b.name AS barber_name FROM barber_blocks bl JOIN barbers b ON b.id = bl.barber_id WHERE bl.uid = ? ORDER BY bl.start_at ASC').all(uid);
        return sendJson(res, 200, { ok: true, blocks: rows });
      }
      if (pathname === '/api/blocks' && method === 'POST') {
        const body = await readJsonBody(req);
        const barberId = toInt(body.barber_id, 0);
        if (!db.prepare('SELECT id FROM barbers WHERE id = ? AND uid = ? AND active = 1').get(barberId, uid)) return sendJson(res, 404, { error: 'Barbeiro ativo não encontrado.' });
        const sMs = parseIsoMs(body.start_at);
        const eMs = parseIsoMs(body.end_at);
        if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) return sendJson(res, 400, { error: 'Intervalo inválido.' });
        const info = db.prepare('INSERT INTO barber_blocks (uid, barber_id, start_at, end_at, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(uid, barberId, cleanStr(body.start_at, 30), cleanStr(body.end_at, 30), cleanStr(body.reason || 'Folga / Intervalo', 120), nowIso());
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }
      const blockMatch = pathname.match(/^\/api\/blocks\/(\d+)$/);
      if (blockMatch && method === 'DELETE') {
        db.prepare('DELETE FROM barber_blocks WHERE id = ? AND uid = ?').run(Number(blockMatch[1]), uid);
        return sendJson(res, 200, { ok: true });
      }

      // --- SERVICES (with numbered code_num 1, 2, 3...) ---
      if (pathname === '/api/services' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM services WHERE uid = ? ORDER BY code_num ASC, id ASC').all(uid)
          .map((sv) => ({ ...sv, photo_url: sv.photo_url === 'none' ? '' : (sv.photo_url || autoMatchServicePhoto(sv.name)) }));
        return sendJson(res, 200, { ok: true, services: rows });
      }
      if (pathname === '/api/services' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        const priceCents = toInt(body.price_cents, -1);
        const durationMin = Math.max(5, Math.min(300, toInt(body.duration_min, 30)));
        const category = cleanStr(body.category || 'Cortes', 32);
        let photoUrl = autoMatchServicePhoto(name);
        if (body.photo_url === 'none') {
          photoUrl = 'none';
        } else if (typeof body.photo_url === 'string' && body.photo_url.trim()) {
          if (body.photo_url.startsWith('/gallery/') || (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.photo_url) && body.photo_url.length <= 260000)) {
            photoUrl = body.photo_url;
          }
        }
        if (!name || priceCents < 0) return sendJson(res, 400, { error: 'Nome e preço obrigatórios.' });
        const maxCode = db.prepare('SELECT COALESCE(MAX(code_num), 0) AS m FROM services WHERE uid = ?').get(uid).m;
        const codeNum = toInt(body.code_num, maxCode + 1);
        const info = db.prepare('INSERT INTO services (uid, code_num, name, price_cents, duration_min, photo_url, category, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)')
          .run(uid, codeNum, name, priceCents, durationMin, photoUrl, category, nowIso());
        return sendJson(res, 201, { ok: true, service: db.prepare('SELECT * FROM services WHERE id = ?').get(Number(info.lastInsertRowid)) });
      }
      const svcMatch = pathname.match(/^\/api\/services\/(\d+)$/);
      if (svcMatch && method === 'PUT') {
        const sid = Number(svcMatch[1]);
        const curSvc = db.prepare('SELECT * FROM services WHERE id = ? AND uid = ?').get(sid, uid);
        if (!curSvc) return sendJson(res, 404, { error: 'Serviço não encontrado.' });
        const body = await readJsonBody(req);
        const name = cleanStr(body.name || curSvc.name, 80);
        const priceCents = body.price_cents !== undefined ? Math.max(0, toInt(body.price_cents, curSvc.price_cents)) : curSvc.price_cents;
        const durationMin = body.duration_min !== undefined ? Math.max(5, Math.min(300, toInt(body.duration_min, curSvc.duration_min))) : curSvc.duration_min;
        const category = cleanStr(body.category || curSvc.category || 'Cortes', 32);
        let photoUrl = curSvc.photo_url || autoMatchServicePhoto(name);
        if (body.photo_url === 'none') {
          photoUrl = 'none';
        } else if (typeof body.photo_url === 'string' && body.photo_url.trim()) {
          if (body.photo_url.startsWith('/gallery/') || (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.photo_url) && body.photo_url.length <= 260000)) {
            photoUrl = body.photo_url;
          }
        }
        db.prepare('UPDATE services SET name=?, price_cents=?, duration_min=?, photo_url=?, category=? WHERE id=? AND uid=?')
          .run(name, priceCents, durationMin, photoUrl, category, sid, uid);
        return sendJson(res, 200, { ok: true, service: db.prepare('SELECT * FROM services WHERE id = ?').get(sid) });
      }
      if (svcMatch && method === 'DELETE') {
        db.prepare('DELETE FROM services WHERE id = ? AND uid = ?').run(Number(svcMatch[1]), uid);
        return sendJson(res, 200, { ok: true });
      }

      // --- CLIENTS (with created_at, cut history, pending payments, cancel debts & prepay authorization) ---
      if (pathname === '/api/clients' && method === 'GET') {
        const q = cleanStr(parsedUrl.searchParams.get('q') || '', 80);
        const rows = q
          ? db.prepare('SELECT * FROM clients WHERE uid = ? AND (name LIKE ? OR phone LIKE ?) ORDER BY id DESC').all(uid, `%${q}%`, `%${q}%`)
          : db.prepare('SELECT * FROM clients WHERE uid = ? ORDER BY id DESC').all(uid);
        const pendStmt = db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS c FROM sales WHERE uid = ? AND client_id = ? AND payment_status = 'pendente'");
        const debtStmt = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM client_cancel_debts WHERE uid = ? AND status = 'pendente' AND (client_id = ? OR (? != '' AND replace(replace(replace(replace(client_phone, ' ', ''), '-', ''), '(', ''), ')', '') LIKE ?))");
        return sendJson(res, 200, {
          ok: true,
          clients: rows.map((c) => {
            const dig = String(c.phone || '').replace(/\D/g, '');
            const cancelDebt = debtStmt.get(uid, c.id, dig, dig.length >= 8 ? `%${dig.slice(-8)}` : '__NONE__').c || 0;
            return { ...c, pending_cents: pendStmt.get(uid, c.id).c, cancel_debt_cents: cancelDebt };
          }),
          cancel_debts: db.prepare("SELECT * FROM client_cancel_debts WHERE uid = ? AND status = 'pendente' ORDER BY id DESC LIMIT 50").all(uid)
        });
      }
      if (pathname === '/api/clients' && method === 'POST') {
        const cliCount = db.prepare('SELECT COUNT(*) AS c FROM clients WHERE uid = ?').get(uid).c;
        if (cliCount >= license.limits.max_clients) {
          return sendJson(res, 403, { error: `Limite de ${license.limits.max_clients} clientes do plano Free atingido. Faça upgrade para clientes ilimitados.` });
        }
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Nome do cliente é obrigatório.' });
        const email = cleanStr(body.email, 120).trim().toLowerCase();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return sendJson(res, 400, { error: 'O e-mail do cliente está incompleto.' });
        const allowWithoutPrepay = body.allow_booking_without_prepay ? 1 : 0;
        const info = db.prepare('INSERT INTO clients (uid, name, phone, email, notes, allow_booking_without_prepay, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)')
          .run(uid, name, cleanStr(body.phone, 30), email, cleanStr(body.notes, 240), allowWithoutPrepay, nowIso());
        return sendJson(res, 201, { ok: true, client: db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(info.lastInsertRowid)) });
      }
      // Personal access: each client gets a link and a code that work only in this shop.
      if (pathname === '/api/clients/send-access' && method === 'POST') {
        const body = await readJsonBody(req);
        const ids = [...new Set((Array.isArray(body.client_ids) ? body.client_ids : []).map((x) => toInt(x, 0)).filter((x) => x > 0))].slice(0, 500);
        const channel = body.channel === 'email' ? 'email' : 'whatsapp';
        if (!ids.length) return sendJson(res, 400, { error: 'Marque pelo menos um cliente.' });
        const shop = db.prepare('SELECT shop_name, public_slug FROM shop_settings WHERE uid = ?').get(uid) || {};
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
        const base = `${isHttpsReq(req) || process.env.VERCEL === '1' ? 'https' : 'http'}://${host}/agendar/${encodeURIComponent(shop.public_slug || slugifyShop(shop.shop_name, uid))}`;
        const out = { ok: true, channel, messages: [], sent: 0, failed: 0, skipped: [], left: 0 };
        const today = nowIso().slice(0, 10);
        let budget = 50 - db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE uid = ? AND action = 'CLIENT_ACCESS_EMAIL' AND created_at >= ?").get(uid, today).c;
        if (channel === 'email' && !canSendCodes()) return sendJson(res, 503, { error: 'O envio por e-mail ainda não está ligado. Use o WhatsApp.' });
        for (const id of ids) {
          const cli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(id, uid);
          if (!cli) continue;
          const phone = String(cli.phone || '').replace(/\D/g, '');
          if (channel === 'whatsapp' ? phone.length < 10 : !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cli.email || '')) { out.skipped.push(cli.name); continue; }
          if (channel === 'email' && budget <= 0) { out.left += 1; continue; }
          const code = clientAccessCode(uid, id, body.renew === true);
          const link = `${base}?acesso=${code}`;
          const nice = `${code.slice(0, 4)}-${code.slice(4)}`;
          if (channel === 'whatsapp') {
            const text = `Olá, ${cli.name}! Este é o seu acesso para marcar horário na ${shop.shop_name}:\n${link}\n\nSeu código: ${nice}\nEle é só seu e vale só nesta barbearia. Se perder, é só nos pedir outro.`;
            out.messages.push({ id, name: cli.name, url: `https://wa.me/${phone.startsWith('55') && phone.length > 11 ? phone : `55${phone}`}?text=${encodeURIComponent(text)}` });
          } else {
            const ok = await deliverBrandedEmail(cli.email, `${String(shop.shop_name).slice(0, 60)}: seu acesso para marcar horário`, mailCard(`Olá, ${escapeHtml(cli.name)}!`, `Este é o seu acesso para marcar horário na <strong>${escapeHtml(shop.shop_name)}</strong>.</p><p style="text-align:center;"><a href="${link}" style="display:inline-block;background:#10b981;color:#052e16;font-weight:800;text-decoration:none;padding:13px 26px;border-radius:10px;">Marcar meu horário</a>`, nice, 'O código é só seu e vale só nesta barbearia. Se perder, peça outro para ela.'));
            if (!ok) { out.failed += 1; continue; }
            out.sent += 1; budget -= 1;
            logAudit(uid, user.name || user.email, 'CLIENT_ACCESS_EMAIL', 'client', id, `Acesso enviado por e-mail para ${cli.name}`);
          }
          db.prepare('UPDATE clients SET access_sent_at = ? WHERE id = ?').run(nowIso(), id);
        }
        return sendJson(res, 200, out);
      }
      const cliPrepayAuthMatch = pathname.match(/^\/api\/clients\/(\d+)\/prepay-auth$/);
      if (cliPrepayAuthMatch && method === 'PUT') {
        const cid = Number(cliPrepayAuthMatch[1]);
        const body = await readJsonBody(req);
        const allow = body.allow_booking_without_prepay ? 1 : 0;
        const r = db.prepare('UPDATE clients SET allow_booking_without_prepay = ? WHERE id = ? AND uid = ?').run(allow, cid, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        return sendJson(res, 200, { ok: true, id: cid, allow_booking_without_prepay: allow });
      }
      const debtPayMatch = pathname.match(/^\/api\/clients\/cancel-debts\/(\d+)\/pay$/);
      if (debtPayMatch && method === 'POST') {
        const did = Number(debtPayMatch[1]);
        const r = db.prepare("UPDATE client_cancel_debts SET status = 'pago', paid_at = ? WHERE id = ? AND uid = ? AND status = 'pendente'").run(nowIso(), did, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Débito de cancelamento não encontrado ou já quitado.' });
        return sendJson(res, 200, { ok: true, id: did, status: 'pago' });
      }
      const cliHistMatch = pathname.match(/^\/api\/clients\/(\d+)\/history$/);
      if (cliHistMatch && method === 'GET') {
        const cid = Number(cliHistMatch[1]);
        const client = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(cid, uid);
        if (!client) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        const sales = db.prepare('SELECT * FROM sales WHERE uid = ? AND client_id = ? ORDER BY id DESC').all(uid, cid);
        return sendJson(res, 200, { ok: true, client, sales });
      }
      const redeemMatch = pathname.match(/^\/api\/clients\/(\d+)\/redeem$/);
      if (redeemMatch && method === 'POST') {
        const cid = Number(redeemMatch[1]);
        const target = (db.prepare('SELECT loyalty_target FROM shop_settings WHERE uid = ?').get(uid) || {}).loyalty_target || 10;
        const client = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(cid, uid);
        if (!client) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        if (client.loyalty_points < target) return sendJson(res, 400, { error: `Pontos insuficientes (${client.loyalty_points}/${target}).` });
        db.prepare('UPDATE clients SET loyalty_points = loyalty_points - ? WHERE id = ? AND uid = ?').run(target, cid, uid);
        return sendJson(res, 200, { ok: true, redeemed_points: target, client: db.prepare('SELECT * FROM clients WHERE id = ?').get(cid) });
      }

const EXCLUSIVE_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days validity for active exclusive service

function expireStaleExclusiveAppointments(uid) {
  const cutoffIso = new Date(Date.now() - EXCLUSIVE_TTL_MS).toISOString();
  db.prepare(
    "UPDATE appointments SET status = 'cancelado', cancel_reason = 'Expirado automaticamente após 3 dias (sem entrada em caixa)', canceled_at = ? WHERE uid = ? AND is_exclusive = 1 AND status = 'em_execucao' AND created_at < ?"
  ).run(nowIso(), uid, cutoffIso);
}

      // --- APPOINTMENTS (supports registered OR walk-in/avulso client!) ---
      if (pathname === '/api/appointments' && method === 'GET') {
        expireStaleExclusiveAppointments(uid);
        const dateFilter = cleanStr(parsedUrl.searchParams.get('date') || '', 10);
        const barberFilter = toInt(parsedUrl.searchParams.get('barber_id'), 0);
        let sql = `
          SELECT a.*, b.name AS barber_name, b.barber_code,
                 COALESCE(c.name, a.client_label, 'Cliente Avulso') AS client_name,
                 COALESCE(c.phone, a.client_phone, '') AS resolved_phone,
                 COALESCE(c.loyalty_points, 0) AS client_points,
                 COALESCE(c.total_visits, 0) AS client_total_visits,
                 s.name AS service_name,
                 s.price_cents AS service_price_cents
          FROM appointments a
          JOIN barbers b ON b.id = a.barber_id
          LEFT JOIN clients c ON c.id = a.client_id
          JOIN services s ON s.id = a.service_id
          WHERE a.uid = ?`;
        const params = [uid];
        if (dateFilter) { sql += ' AND substr(a.scheduled_at, 1, 10) = ?'; params.push(dateFilter); }
        if (barberFilter > 0) { sql += ' AND a.barber_id = ?'; params.push(barberFilter); }
        sql += ' ORDER BY a.scheduled_at ASC, a.id ASC';
        const rows = db.prepare(sql).all(...params);
        const settings = db.prepare('SELECT shop_name, owner_whatsapp FROM shop_settings WHERE uid = ?').get(uid);
        const shopLabel = (settings && settings.shop_name) || user.shop_name;
        const enriched = rows.map((r) => {
          const dtHuman = r.scheduled_at.replace('T', ' às ');
          const msg = `Olá ${r.client_name}! Confirmando seu horário de ${r.service_name} com ${r.barber_name} na ${shopLabel} em ${dtHuman}. Te esperamos!`;
          const exCreatedMs = r.is_exclusive ? Date.parse(r.created_at || '') : NaN;
          const exclusiveExpiresAt = Number.isFinite(exCreatedMs) ? new Date(exCreatedMs + EXCLUSIVE_TTL_MS).toISOString() : null;
          return {
            ...r,
            exclusive_expires_at: exclusiveExpiresAt,
            client_phone: r.resolved_phone,
            whatsapp_url: formatWaLink(r.resolved_phone, msg),
            owner_alert_url: settings && settings.owner_whatsapp
              ? formatWaLink(settings.owner_whatsapp, `[UltraBarber] Próximo corte: ${r.client_name} (${r.service_name}) com ${r.barber_name} em ${dtHuman}.`)
              : ''
          };
        });
        return sendJson(res, 200, { ok: true, appointments: enriched });
      }

      if (pathname === '/api/appointments/request-cancel-all' && method === 'POST') {
        const body = await readJsonBody(req);
        const scope = body.scope === 'all' ? 'all' : 'today';
        const reason = cleanStr(body.reason || 'Motivo de força maior: peço gentilmente que considere o cancelamento do horário. Quem pagou antecipado terá estorno garantido mediante comprovante.', 400);
        const pwd = String(body.password || '');
        const reqCode = cleanStr(body.access_code || '', 30).toUpperCase();
        const shopRow = db.prepare('SELECT shop_access_code, owner_whatsapp, phone FROM shop_settings WHERE uid = ?').get(uid) || {};
        if (!reqCode || reqCode !== String(shopRow.shop_access_code || '').toUpperCase() || !verifySecret(pwd, user.password_hash)) {
          return sendJson(res, 403, { error: 'Informe corretamente sua senha de gerente e seu Código Único para enviar a solicitação de cancelamento aos clientes.' });
        }
        const ts = nowIso();
        const todayStr = localDateStr();
        const sqlWhere = scope === 'today'
          ? "uid = ? AND status IN ('agendado','confirmado','em_execucao') AND substr(scheduled_at, 1, 10) = ?"
          : "uid = ? AND status IN ('agendado','confirmado','em_execucao') AND substr(scheduled_at, 1, 10) >= ?";
        const affected = db.prepare(`SELECT id FROM appointments WHERE ${sqlWhere}`).all(uid, todayStr);
        if (!affected.length) {
          return sendJson(res, 404, { error: 'Nenhum serviço em aberto encontrado para o período selecionado.' });
        }
        db.prepare(`UPDATE appointments SET cancel_requested_at = ?, cancel_request_reason = ?, client_declined_cancel = 0 WHERE ${sqlWhere}`).run(ts, reason, uid, todayStr);
        logAudit(uid, user.email, 'REQUEST_CANCEL_ALL', 'appointments', affected.length, `Solicitação enviada (${scope}): ${reason.slice(0, 80)}`);
        return sendJson(res, 200, {
          ok: true,
          notified_count: affected.length,
          message: `📢 Solicitação enviada para ${affected.length} atendimento(s)! Os clientes receberão o alerta no link deles para confirmar ou manter a marcação (os serviços NÃO foram cancelados automaticamente).`
        });
      }

      if (pathname === '/api/appointments' && method === 'POST') {
        const body = await readJsonBody(req);
        const barberId = toInt(body.barber_id, 0);
        const serviceId = toInt(body.service_id, 0);
        const isExclusive = Boolean(body.is_exclusive);
        const isImmediate = Boolean(body.immediate) || (isExclusive && !cleanStr(body.scheduled_at, 25));
        const scheduledAt = isImmediate ? localDateTimeStr() : cleanStr(body.scheduled_at, 25);
        let barber = barberId ? db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ? AND active = 1').get(barberId, uid) : null;
        if (!barber) barber = db.prepare('SELECT * FROM barbers WHERE uid = ? AND active = 1 ORDER BY id ASC LIMIT 1').get(uid);
        let service = serviceId ? db.prepare('SELECT * FROM services WHERE id = ? AND uid = ?').get(serviceId, uid) : null;
        if (!service && body.allow_custom_service) {
          service = db.prepare("SELECT * FROM services WHERE uid = ? AND lower(name) = 'serviço avulso / personalizado' LIMIT 1").get(uid);
          if (!service) {
            const insSvc = db.prepare("INSERT INTO services (uid, name, price_cents, duration_min, active, created_at) VALUES (?, 'Serviço Avulso / Personalizado', 0, 30, 1, ?)").run(uid, nowIso());
            service = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(insSvc.lastInsertRowid));
          }
        }
        if (!barber || !service) return sendJson(res, 404, { error: 'Cadastre ao menos um barbeiro ativo antes de incluir marcações.' });

        let clientId = null;
        let clientLabel = cleanStr(body.client_label || 'Cliente 01', 80);
        let clientPhone = cleanStr(body.client_phone, 30);
        if (body.client_id) {
          const cli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(toInt(body.client_id), uid);
          if (cli) { clientId = cli.id; clientLabel = cli.name; clientPhone = cli.phone; }
        }
        const startMs = parseIsoMs(scheduledAt);
        if (!Number.isFinite(startMs)) return sendJson(res, 400, { error: 'Data/hora inválida.' });

        const win = getBookingWindowConfig(uid);
        const schedDate = scheduledAt.slice(0, 10);
        const nowMs = Date.now();
        if (schedDate < win.todayStr) {
          return sendJson(res, 400, { error: 'Não é possível registrar agendamentos em datas retroativas.' });
        }
        if (schedDate > win.maxDateStr) {
          return sendJson(res, 400, { error: `Agendamentos são permitidos com até ${win.maxAdvanceDays} dias de antecedência.` });
        }
        if (!isExclusive) {
          if (startMs < nowMs) {
            return sendJson(res, 400, { error: 'Não é possível agendar em um horário que já passou.' });
          }
          if (startMs < nowMs + win.minAdvanceMin * 60000) {
            return sendJson(res, 400, {
              error: `Agendamentos normais exigem pelo menos ${win.minAdvanceMin} min de antecedência. Para atender agora, use "Atendimento Exclusivo (Agora)".`
            });
          }
        } else {
          expireStaleExclusiveAppointments(uid);
          // Strict 1-at-a-time exclusive rule
          const activeExclusive = db
            .prepare("SELECT id, client_label FROM appointments WHERE uid = ? AND is_exclusive = 1 AND status = 'em_execucao' LIMIT 1")
            .get(uid);
          if (activeExclusive) {
            return sendJson(res, 409, {
              code: 'EXCLUSIVE_IN_PROGRESS',
              error: `Já existe um atendimento exclusivo em execução (${activeExclusive.client_label}). Finalize ou cancele o atual antes de iniciar outro.`
            });
          }
          if (!isImmediate && startMs < nowMs - 60000) {
            return sendJson(res, 400, { error: 'Horário retroativo não permitido mesmo em atendimento exclusivo.' });
          }
        }

        const resolvedBarberId = Number(barber.id);
        const resolvedServiceId = Number(service.id);
        const durationMin = Math.max(5, toInt(body.duration_min, service.duration_min || 30));
        const priceCents = body.price_cents !== undefined ? Math.max(0, toInt(body.price_cents, service.price_cents || 0)) : (Number(service.price_cents) || 0);
        if (!isExclusive) {
          const conflict = hasBarberConflict(uid, resolvedBarberId, startMs, startMs + durationMin * 60000);
          if (conflict.conflict) {
            return sendJson(res, 409, {
              error: conflict.type === 'block' ? `Horário bloqueado para ${barber.name}: ${conflict.reason}.` : `Conflito de horário: ${barber.name} já tem atendimento nesse intervalo.`,
              conflict
            });
          }
        }
        const initialStatus = isExclusive ? 'em_execucao' : 'agendado';
        const bookedVia = isExclusive ? 'exclusivo_gerente' : 'painel';
        const info = db
          .prepare(
            `INSERT INTO appointments (uid, barber_id, client_id, client_label, client_phone, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, is_exclusive, booked_via, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(uid, resolvedBarberId, clientId, clientLabel || 'Cliente Avulso', clientPhone || '', resolvedServiceId, scheduledAt, durationMin, priceCents, Number(barber.commission_pct ?? 50), initialStatus, isExclusive ? 1 : 0, bookedVia, cleanStr(body.notes || '', 200), nowIso());
        dispatchOptionalWhatsappWebhook(uid, 'appointment_created', { barber: barber.name, client: clientLabel, service: service.name, scheduled_at: scheduledAt, is_exclusive: isExclusive });
        return sendJson(res, 201, { ok: true, appointment: db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(info.lastInsertRowid)) });
      }

      const completeMatch = pathname.match(/^\/api\/appointments\/(\d+)\/complete$/);
      if (completeMatch && method === 'POST') {
        const apptId = Number(completeMatch[1]);
        const body = await readJsonBody(req);
        const paymentMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : 'pix';
        const paymentStatus = body.payment_status === 'pendente' ? 'pendente' : 'pago';

        db.exec('BEGIN IMMEDIATE');
        try {
          const appt = db.prepare('SELECT * FROM appointments WHERE id = ? AND uid = ?').get(apptId, uid);
          if (!appt) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Agendamento não encontrado.' }); }
          if (appt.status === 'concluido') { db.exec('ROLLBACK'); return sendJson(res, 409, { error: 'Agendamento já concluído.' }); }
          if (appt.status === 'cancelado') { db.exec('ROLLBACK'); return sendJson(res, 409, { error: 'Agendamento cancelado.' }); }

          const barber = db.prepare('SELECT * FROM barbers WHERE id = ?').get(appt.barber_id);
          const svc = db.prepare('SELECT name, code_num FROM services WHERE id = ?').get(appt.service_id);
          const cli = appt.client_id ? db.prepare('SELECT * FROM clients WHERE id = ?').get(appt.client_id) : null;
          const clientName = cli ? cli.name : appt.client_label || 'Cliente Avulso';
          const commissionCents = Math.round((appt.price_cents * appt.commission_pct) / 100);
          const ts = nowIso();
          const startMs = parseIsoMs(appt.scheduled_at);
          const advancedEarly = Number.isFinite(startMs) && Date.now() < startMs;
          const updatedNotes = advancedEarly && !String(appt.notes || '').includes('[Adiantado]')
            ? `${appt.notes ? appt.notes + ' · ' : ''}[Adiantado — horário liberado]`
            : (appt.notes || '');

          db.prepare("UPDATE appointments SET status = 'concluido', commission_cents = ?, notes = ?, completed_at = ? WHERE id = ? AND uid = ?")
            .run(commissionCents, updatedNotes, ts, apptId, uid);

          // Mirror into sales so Barber Portal & Commission Balances stay 100% unified!
          const saleInfo = db
            .prepare(
              `INSERT INTO sales (uid, barber_id, barber_code, barber_name, client_id, client_label, client_phone, total_cents, commission_pct, commission_cents, payment_status, payment_method, notes, appointment_id, created_at, paid_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(uid, appt.barber_id, barber ? barber.barber_code : '', barber ? barber.name : '', appt.client_id, clientName, cli ? cli.phone : appt.client_phone, appt.price_cents, appt.commission_pct, commissionCents, paymentStatus, paymentMethod, appt.notes, apptId, ts, paymentStatus === 'pago' ? ts : null, ts);
          const saleId = Number(saleInfo.lastInsertRowid);
          db.prepare('INSERT INTO sale_items (sale_id, item_type, ref_id, item_code, name, qty, unit_cents, subtotal_cents) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
            .run(saleId, 'service', appt.service_id, String(svc ? svc.code_num : 1), svc ? svc.name : 'Serviço', appt.price_cents, appt.price_cents);

          let cashEntryId = null;
          if (paymentStatus === 'pago') {
            const cInfo = db.prepare(
              `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, barber_id, commission_cents, appointment_id, sale_id, occurred_at, created_at)
               VALUES (?, 'entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(uid, `${svc ? svc.name : 'Serviço'} — ${clientName}`, appt.price_cents, paymentMethod, appt.barber_id, commissionCents, apptId, saleId, ts, ts);
            cashEntryId = Number(cInfo.lastInsertRowid);
          }

          let updatedClient = null;
          if (appt.client_id) {
            db.prepare('UPDATE clients SET loyalty_points = loyalty_points + 1, total_visits = total_visits + 1 WHERE id = ? AND uid = ?').run(appt.client_id, uid);
            updatedClient = db.prepare('SELECT * FROM clients WHERE id = ?').get(appt.client_id);
          }
          db.exec('COMMIT');

          const target = (db.prepare('SELECT loyalty_target FROM shop_settings WHERE uid = ?').get(uid) || {}).loyalty_target || 10;
          return sendJson(res, 200, {
            ok: true, appointment_id: apptId, sale_id: saleId, cash_entry_id: cashEntryId,
            price_cents: appt.price_cents, commission_cents: commissionCents, net_shop_cents: appt.price_cents - commissionCents,
            client: updatedClient, free_cut_ready: Boolean(updatedClient && updatedClient.loyalty_points >= target)
          });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }

      const markDoneMatch = pathname.match(/^\/api\/appointments\/(\d+)\/mark-done$/);
      if (markDoneMatch && method === 'POST') {
        const aid = Number(markDoneMatch[1]);
        const appt = db.prepare('SELECT * FROM appointments WHERE id = ? AND uid = ?').get(aid, uid);
        if (!appt) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
        const startMs = parseIsoMs(appt.scheduled_at);
        const advancedEarly = Number.isFinite(startMs) && Date.now() < startMs;
        const newNotes = advancedEarly && !String(appt.notes || '').includes('[Adiantado]')
          ? `${appt.notes ? appt.notes + ' · ' : ''}[Adiantado — horário liberado]`
          : (appt.notes || '');
        db.prepare("UPDATE appointments SET status = 'concluido', notes = ?, completed_at = ? WHERE id = ? AND uid = ?")
          .run(newNotes, nowIso(), aid, uid);
        return sendJson(res, 200, { ok: true, id: aid, status: 'concluido', advanced_early: advancedEarly, slot_released: advancedEarly });
      }

      const cancelMatch = pathname.match(/^\/api\/appointments\/(\d+)\/cancel$/);
      if (cancelMatch && method === 'POST') {
        const aid = Number(cancelMatch[1]);
        const body = await readJsonBody(req);
        const reason = cleanStr(body.reason || 'Cancelamento avulso', 200);
        const ts = nowIso();
        const r = db.prepare("UPDATE appointments SET status = 'cancelado', cancel_reason = ?, canceled_at = ? WHERE id = ? AND uid = ? AND status != 'concluido'").run(reason, ts, aid, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Agendamento não encontrado ou já concluído.' });
        logAudit(uid, user.email, 'CANCEL_APPOINTMENT', 'appointment', aid, `motivo=${reason}`);
        return sendJson(res, 200, { ok: true, id: aid, status: 'cancelado', cancel_reason: reason, canceled_at: ts });
      }

      // --- CASH ---
      if (pathname === '/api/cash' && method === 'GET') {
        const rows = db.prepare('SELECT c.*, b.name AS barber_name FROM cash_entries c LEFT JOIN barbers b ON b.id = c.barber_id WHERE c.uid = ? ORDER BY c.occurred_at DESC, c.id DESC LIMIT 120').all(uid);
        return sendJson(res, 200, { ok: true, entries: rows });
      }
      if (pathname === '/api/cash' && method === 'POST') {
        const body = await readJsonBody(req);
        const type = body.type === 'saida' ? 'saida' : 'entrada';
        if (type === 'saida' && user.role && user.role !== 'dono' && user.role !== 'socio_gerente') {
          const p = user.permissions || {};
          if (!p.caixa_saida) {
            return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Você não tem autorização para lançar saída no caixa. Solicite autorização ao Gerente Principal.' });
          }
        }
        const description = cleanStr(body.description, 160);
        const amountCents = toInt(body.amount_cents, -1);
        const payMethod = VALID_PAY_METHODS.includes(body.payment_method) ? body.payment_method : 'pix';
        if (!description || amountCents <= 0) return sendJson(res, 400, { error: 'Descrição e valor (> 0) obrigatórios.' });
        const ts = nowIso();
        const info = db.prepare('INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid, type, cleanStr(body.category || (type === 'saida' ? 'despesa' : 'avulso'), 40), description, amountCents, payMethod, ts, ts);
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }
      const cashDelMatch = pathname.match(/^\/api\/cash\/(\d+)$/);
      if (cashDelMatch && method === 'DELETE') {
        const body = await readJsonBody(req);
        if (!verifyAdminPin(user, body.admin_pin)) return sendJson(res, 403, { error: 'Senha Mestra obrigatória para excluir lançamento de caixa.' });
        const id = Number(cashDelMatch[1]);
        const row = db.prepare('SELECT * FROM cash_entries WHERE id = ? AND uid = ?').get(id, uid);
        if (!row) return sendJson(res, 404, { error: 'Lançamento não encontrado.' });
        db.prepare('DELETE FROM cash_entries WHERE id = ? AND uid = ?').run(id, uid);
        logAudit(uid, user.email, 'DELETE_CASH', 'cash', id, `${row.description} (${row.amount_cents}c)`);
        return sendJson(res, 200, { ok: true });
      }

      // --- INVENTORY (Barcode/QR, Edit, Protected Delete, Non-negative Adjust) ---
      if (pathname === '/api/inventory' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM inventory WHERE uid = ? ORDER BY (qty <= min_qty) DESC, name ASC').all(uid);
        return sendJson(res, 200, { ok: true, items: rows });
      }
      if (pathname === '/api/inventory/by-code' && method === 'GET') {
        const code = cleanStr(parsedUrl.searchParams.get('code') || '', 80);
        if (!code) return sendJson(res, 400, { error: 'Código obrigatório.' });
        const item = db.prepare('SELECT * FROM inventory WHERE uid = ? AND (barcode = ? OR UPPER(sku) = UPPER(?)) LIMIT 1').get(uid, code, code);
        return sendJson(res, 200, { ok: true, found: Boolean(item), item: item || null });
      }
      if (pathname === '/api/inventory' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 100);
        if (!name) return sendJson(res, 400, { error: 'Nome do produto é obrigatório.' });
        const ts = nowIso();
        const info = db
          .prepare('INSERT INTO inventory (uid, name, sku, barcode, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid, name, cleanStr(body.sku, 40), cleanStr(body.barcode, 80), Math.max(0, toInt(body.qty, 0)), Math.max(0, toInt(body.min_qty, 3)), Math.max(0, toInt(body.cost_cents, 0)), Math.max(0, toInt(body.sale_cents, 0)), ts, ts);
        return sendJson(res, 201, { ok: true, item: db.prepare('SELECT * FROM inventory WHERE id = ?').get(Number(info.lastInsertRowid)) });
      }
      const invIdMatch = pathname.match(/^\/api\/inventory\/(\d+)$/);
      if (invIdMatch && method === 'PUT') {
        const id = Number(invIdMatch[1]);
        const cur = db.prepare('SELECT * FROM inventory WHERE id = ? AND uid = ?').get(id, uid);
        if (!cur) return sendJson(res, 404, { error: 'Produto não encontrado.' });
        const body = await readJsonBody(req);
        db.prepare('UPDATE inventory SET name=?, sku=?, barcode=?, min_qty=?, cost_cents=?, sale_cents=?, updated_at=? WHERE id=? AND uid=?')
          .run(cleanStr(body.name || cur.name, 100), cleanStr(body.sku ?? cur.sku, 40), cleanStr(body.barcode ?? cur.barcode, 80), Math.max(0, toInt(body.min_qty ?? cur.min_qty, cur.min_qty)), Math.max(0, toInt(body.cost_cents ?? cur.cost_cents, cur.cost_cents)), Math.max(0, toInt(body.sale_cents ?? cur.sale_cents, cur.sale_cents)), nowIso(), id, uid);
        return sendJson(res, 200, { ok: true, item: db.prepare('SELECT * FROM inventory WHERE id = ?').get(id) });
      }
      if (invIdMatch && method === 'DELETE') {
        const id = Number(invIdMatch[1]);
        const body = await readJsonBody(req);
        if (!verifyAdminPin(user, body.admin_pin)) return sendJson(res, 403, { error: 'Senha Mestra obrigatória para excluir produto.' });
        const cur = db.prepare('SELECT * FROM inventory WHERE id = ? AND uid = ?').get(id, uid);
        if (!cur) return sendJson(res, 404, { error: 'Produto não encontrado.' });
        db.prepare('DELETE FROM inventory WHERE id = ? AND uid = ?').run(id, uid);
        logAudit(uid, user.email, 'DELETE_PRODUCT', 'inventory', id, cur.name);
        return sendJson(res, 200, { ok: true });
      }
      const invAdjMatch = pathname.match(/^\/api\/inventory\/(\d+)\/adjust$/);
      if (invAdjMatch && method === 'POST') {
        const itemId = Number(invAdjMatch[1]);
        const body = await readJsonBody(req);
        const delta = toInt(body.delta, 0);
        if (delta === 0) return sendJson(res, 400, { error: 'Informe delta != 0.' });
        db.exec('BEGIN IMMEDIATE');
        try {
          const item = db.prepare('SELECT * FROM inventory WHERE id = ? AND uid = ?').get(itemId, uid);
          if (!item) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Item não encontrado.' }); }
          const nextQty = item.qty + delta;
          if (nextQty < 0) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: 'STOCK_NEGATIVE_NOT_ALLOWED', current_qty: item.qty }); }
          const ts = nowIso();
          db.prepare('UPDATE inventory SET qty = ?, updated_at = ? WHERE id = ? AND uid = ?').run(nextQty, ts, itemId, uid);
          db.prepare('INSERT INTO inventory_movements (uid, item_id, delta, reason, qty_after, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(uid, itemId, delta, cleanStr(body.reason || 'Ajuste', 120), nextQty, ts);
          db.exec('COMMIT');
          return sendJson(res, 200, { ok: true, item: db.prepare('SELECT * FROM inventory WHERE id = ?').get(itemId) });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }

      // --- CHAIR PIX CHARGE (with local QR SVG!) ---
      if (pathname === '/api/pix/charge' && method === 'POST') {
        const body = await readJsonBody(req);
        const settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        const key = cleanStr(body.key || (settings && settings.pix_key) || '', 100);
        if (!key) return sendJson(res, 400, { error: 'Configure a chave Pix da sua barbearia em Planos & Config antes de cobrar clientes.' });
        const merchantName = cleanStr(body.merchant_name || (settings && settings.pix_merchant_name) || user.shop_name, 25);
        const merchantCity = cleanStr(body.merchant_city || (settings && settings.pix_city) || 'BRASIL', 15);
        const amountCents = Math.max(0, toInt(body.amount_cents, 0));
        const txid = cleanStr(body.txid || `BARBER${Date.now().toString().slice(-6)}`, 25);
        const brCode = buildPixBrCode({ key, merchantName, merchantCity, amountCents, txid });
        return sendJson(res, 200, { ok: true, br_code: brCode, qr_svg: generateQrSvg(brCode, 200), key, merchant_name: merchantName, amount_cents: amountCents, txid });
      }

      // --- AUDIT LOG & LGPD EXPORT ---
      if (pathname === '/api/audit' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM audit_log WHERE uid = ? ORDER BY id DESC LIMIT 80').all(uid);
        return sendJson(res, 200, { ok: true, logs: rows });
      }

      if (pathname === '/api/export/json' && method === 'GET') {
        return sendJson(res, 200, {
          exported_at: nowIso(), app: 'UltraBarber', version: APP_VERSION,
          user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan, role: user.role, permissions: user.permissions, unit_id: user.unit_id },
          barbers: db.prepare('SELECT id, barber_code, name, specialty, commission_pct, active, deleted_at, created_at FROM barbers WHERE uid = ?').all(uid),
          services: db.prepare('SELECT * FROM services WHERE uid = ?').all(uid),
          clients: db.prepare('SELECT * FROM clients WHERE uid = ?').all(uid),
          appointments: db.prepare('SELECT * FROM appointments WHERE uid = ?').all(uid),
          sales: db.prepare('SELECT * FROM sales WHERE uid = ?').all(uid),
          commission_payouts: db.prepare('SELECT * FROM commission_payouts WHERE uid = ?').all(uid),
          cash_entries: db.prepare('SELECT * FROM cash_entries WHERE uid = ?').all(uid),
          inventory: db.prepare('SELECT * FROM inventory WHERE uid = ?').all(uid),
          audit_log: db.prepare('SELECT * FROM audit_log WHERE uid = ?').all(uid)
        });
      }

      // --- Owner Security Alerts (e.g., Barber password recovery notifications) ---
      if (pathname === '/api/owner-alerts' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM owner_alerts WHERE uid = ? ORDER BY id DESC LIMIT 30').all(uid);
        return sendJson(res, 200, { ok: true, alerts: rows });
      }
      if (pathname === '/api/owner-alerts/read-all' && method === 'POST') {
        db.prepare('UPDATE owner_alerts SET read_flag = 1 WHERE uid = ?').run(uid);
        return sendJson(res, 200, { ok: true });
      }

      // --- Top 3 Clients Ranking (Month & Year — Most Active Visits vs Highest Total Spend!) ---
      if (pathname === '/api/clients/top' && method === 'GET') {
        const now = new Date();
        const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const yr = `${now.getFullYear()}`;
        function queryTop(prefix, orderCol) {
          return db.prepare(`
            SELECT c.id, c.name, c.phone, c.avatar_data_url, c.total_visits,
                   COUNT(s.id) AS period_visits,
                   COALESCE(SUM(s.total_cents), 0) AS period_spent_cents
            FROM sales s
            JOIN clients c ON c.id = s.client_id AND c.uid = s.uid
            WHERE s.uid = ? AND s.created_at LIKE ?
            GROUP BY c.id
            ORDER BY ${orderCol} DESC, period_spent_cents DESC
            LIMIT 3
          `).all(uid, `${prefix}%`);
        }
        return sendJson(res, 200, {
          ok: true,
          month_label: ym,
          year_label: yr,
          month_active: queryTop(ym, 'period_visits'),
          month_spend: queryTop(ym, 'period_spent_cents'),
          year_active: queryTop(yr, 'period_visits'),
          year_spend: queryTop(yr, 'period_spent_cents')
        });
      }

      // --- Tracked Plan / Booster Pix Checkout (generates unique TXID + QR Code + tracks confirmation) ---
      if (pathname === '/api/plans/checkout' && method === 'POST') {
        const geoCheck = detectGeoAndVpn(req);
        if (geoCheck.vpn_suspected) {
          return sendJson(res, 403, {
            error: 'Desligue o VPN para você conseguir concluir a compra.',
            vpn_blocked: true,
            country: geoCheck.country,
            currency: geoCheck.currency
          });
        }
        const body = await readJsonBody(req);
        const itemType = body.item_type === 'booster' ? 'booster' : 'plan';
        const itemId = cleanStr(body.item_id, 40);
        const found = itemType === 'booster'
          ? BOOSTER_PACKAGES.find((b) => b.id === itemId)
          : PLANS_CATALOG.find((p) => p.id === itemId);
        if (!found) return sendJson(res, 404, { error: 'Plano ou pacote não encontrado.' });
        const amountCents = found.price_cents || 0;
        const currency = ['EUR', 'USD'].includes(String(body.currency || '').toUpperCase())
          ? String(body.currency).toUpperCase()
          : 'BRL';
        const txid = `UB${itemType === 'booster' ? 'B' : 'P'}${uid}${Date.now().toString(36).toUpperCase()}`.replace(/[^A-Z0-9]/g, '').slice(0, 25);
        const ts = nowIso();
        const info = db.prepare(
          `INSERT INTO plan_checkouts (uid, item_type, item_id, item_name, amount_cents, txid, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'aguardando_pix', ?)`
        ).run(uid, itemType, found.id, found.name, amountCents, txid, ts);
        const intlRate = currency === 'EUR' ? 0.17 : (currency === 'USD' ? 0.19 : 1);
        const intlAmount = Math.max(1, Number(((amountCents / 100) * intlRate).toFixed(2)));
        const wiseUrl = 'https://wise.com/pay/me/isaiasm204';
        const paypalUrl = `https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=${encodeURIComponent('isaiasmariano_1@hotmail.com')}&item_name=${encodeURIComponent(`UltraBarber ${found.name} (${txid})`)}&amount=${intlAmount.toFixed(2)}&currency_code=${currency}&no_shipping=1`;
        if (currency === 'EUR') {
          const epcPayload = ['BCD', '002', '1', 'SCT', 'TRWIBEB1XXX', 'ISAIAS MARIANO', 'BE09905003176957', `EUR${intlAmount.toFixed(2)}`, '', '', `${txid} UltraBarber`].join('\n');
          return sendJson(res, 201, {
            ok: true,
            checkout_id: Number(info.lastInsertRowid),
            txid,
            currency: 'EUR',
            rail: 'sepa_epc_qr',
            item_name: found.name,
            amount_cents: Math.round(intlAmount * 100),
            iban: 'BE09905003176957',
            bic: 'TRWIBEB1XXX',
            wise_url: wiseUrl,
            paypal_url: paypalUrl,
            br_code: epcPayload,
            qr_svg: generateQrSvg(epcPayload, 210),
            recipient: 'ISAIAS MARIANO'
          });
        }
        if (currency === 'USD') {
          return sendJson(res, 201, {
            ok: true,
            checkout_id: Number(info.lastInsertRowid),
            txid,
            currency: 'USD',
            rail: 'wise_usd_ach',
            item_name: found.name,
            amount_cents: Math.round(intlAmount * 100),
            wisetag: '@isaiasm204',
            wise_url: wiseUrl,
            routing_number: '084009519',
            account_number: '818921675844572',
            swift_bic: 'TRWIUS35XXX',
            paypal_url: paypalUrl,
            br_code: wiseUrl,
            qr_svg: generateQrSvg(wiseUrl, 210),
            recipient: 'ISAIAS MARIANO'
          });
        }
        const brCode = OFFICIAL_NEXUS_PIX.key && buildPixBrCode({
          key: OFFICIAL_NEXUS_PIX.key,
          merchantName: OFFICIAL_NEXUS_PIX.merchant_name,
          merchantCity: OFFICIAL_NEXUS_PIX.merchant_city,
          amountCents,
          txid
        });
        return sendJson(res, 201, {
          ok: true,
          checkout_id: Number(info.lastInsertRowid),
          txid,
          currency: 'BRL',
          rail: 'pix_emv',
          item_name: found.name,
          amount_cents: amountCents,
          br_code: brCode,
          qr_svg: brCode ? generateQrSvg(brCode, 210) : '',
          paypal_url: paypalUrl,
          card_url: found.stripe_checkout_url ? `${found.stripe_checkout_url}?client_reference_id=${txid}&prefilled_email=${encodeURIComponent(user.email)}` : '',
          card_auto: Boolean(found.stripe_checkout_url && STRIPE_WEBHOOK_SECRET),
          recipient: OFFICIAL_NEXUS_PIX.merchant_name
        });
      }

      // --- Cancel Recurring Plan ONLY (preserves full 30-day paid entitlement, never refunds or revokes immediately) ---
      if (pathname === '/api/plans/cancel' && method === 'POST') {
        const rec = ensureLicenseRow(uid, user.plan || 'free');
        if (!rec.plan || rec.plan === 'free') {
          return sendJson(res, 400, { ok: false, error: 'Sua conta já está no plano gratuito (sem recorrência ativa para cancelar).' });
        }
        if (stripePlans.activeSubscription(uid) && !Number(rec.cancel_at_period_end)) {
          return sendJson(res, 200, {
            ok: true,
            recurrence_canceled: false,
            portal_url: STRIPE_PORTAL_URL,
            message: 'Para parar a cobrança no cartão, abra a página segura do Stripe e entre com o e-mail usado no pagamento. O plano continua ativo até o fim do período pago.'
          });
        }
        const nowMs = Date.now();
        const existingPaidUntilMs = Date.parse(rec.plan_paid_until || '') || 0;
        const paidUntilIso = existingPaidUntilMs > nowMs
          ? new Date(existingPaidUntilMs).toISOString()
          : new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();
        const ts = nowIso();
        db.prepare('UPDATE license_state SET plan_paid_until = ?, cancel_at_period_end = 1, updated_at = ? WHERE uid = ?')
          .run(paidUntilIso, ts, uid);
        const updatedRec = db.prepare('SELECT * FROM license_state WHERE uid = ?').get(uid);
        const licEval = evaluateLicense(updatedRec, nowMs);
        logAudit(uid, user.email, 'PLAN_RECURRENCE_CANCELED', 'license_state', uid, `plano=${rec.plan} ativo_ate=${paidUntilIso}`);
        return sendJson(res, 200, {
          ok: true,
          recurrence_canceled: true,
          refund_issued: false,
          plan: rec.plan,
          plan_paid_until: paidUntilIso,
          paid_days_left: licEval.paid_days_left,
          effective_plan: licEval.effective_plan,
          message: `Recorrência cancelada com sucesso! Seu plano ${rec.plan.toUpperCase()} permanece ativo até ${new Date(paidUntilIso).toLocaleDateString('pt-BR')} (durabilidade integral de 30 dias garantida, sem nova cobrança).`
        });
      }

      const planCheckoutStatusMatch = pathname.match(/^\/api\/plans\/checkout\/(\d+)$/);
      if (planCheckoutStatusMatch && method === 'GET') {
        const ck = db.prepare('SELECT id, status, item_name FROM plan_checkouts WHERE id = ? AND uid = ?').get(Number(planCheckoutStatusMatch[1]), uid);
        return ck ? sendJson(res, 200, { ok: true, ...ck }) : sendJson(res, 404, { error: 'Checkout não encontrado.' });
      }

      // Pix and PayPal have no automatic notice: the app owner checks the money and releases the plan.
      if (pathname.startsWith('/api/owner/checkouts')) {
        const g = db.prepare('SELECT google_linked FROM users WHERE id = ?').get(uid) || {};
        if (!OWNER_EMAIL || String(user.email).toLowerCase() !== OWNER_EMAIL || Number(g.google_linked) !== 1 || (user.role && user.role !== 'dono')) return sendJson(res, 200, { ok: true, checkouts: null });
        if (pathname === '/api/owner/checkouts' && method === 'GET') {
          return sendJson(res, 200, { ok: true, checkouts: db.prepare("SELECT c.id, c.item_type, c.item_name, c.amount_cents, c.txid, c.receipt_note, c.confirmed_at, u.email, u.shop_name FROM plan_checkouts c JOIN users u ON u.id = c.uid WHERE c.status = 'em_verificacao' ORDER BY c.id DESC LIMIT 100").all() });
        }
        const m = pathname.match(/^\/api\/owner\/checkouts\/(\d+)\/(approve|reject)$/);
        if (m && method === 'POST') {
          const ck = db.prepare("SELECT * FROM plan_checkouts WHERE id = ? AND status = 'em_verificacao'").get(Number(m[1]));
          if (!ck) return sendJson(res, 404, { error: 'Pedido não encontrado ou já resolvido.' });
          const ok = m[2] === 'approve';
          if (ok && ck.item_type === 'plan') stripePlans.setPlan(ck.uid, ck.item_id, Date.now() + 31 * 86400000, 1);
          db.prepare('UPDATE plan_checkouts SET status = ? WHERE id = ?').run(ok ? 'pago' : 'recusado', ck.id);
          logAudit(ck.uid, user.email, ok ? 'PLAN_ACTIVATED' : 'PLAN_CHECKOUT_REJECTED', 'plan_checkout', ck.id, `${ck.item_name} | TXID=${ck.txid}`);
          return sendJson(res, 200, { ok: true });
        }
      }

      const planCheckoutConfirmMatch = pathname.match(/^\/api\/plans\/checkout\/(\d+)\/confirm$/);
      if (planCheckoutConfirmMatch && method === 'POST') {
        const cid = Number(planCheckoutConfirmMatch[1]);
        const body = await readJsonBody(req);
        const ck = db.prepare('SELECT * FROM plan_checkouts WHERE id = ? AND uid = ?').get(cid, uid);
        if (!ck) return sendJson(res, 404, { error: 'Checkout não encontrado.' });
        const receiptNote = cleanStr(body.receipt_note || `Confirmado pelo usuário (${ck.txid})`, 160);
        const ts = nowIso();
        db.prepare("UPDATE plan_checkouts SET status = 'em_verificacao', receipt_note = ?, confirmed_at = ? WHERE id = ?")
          .run(receiptNote, ts, cid);
        logAudit(uid, user.email, 'PLAN_CHECKOUT_PIX_SENT', 'plan_checkout', cid, `${ck.item_name} | TXID=${ck.txid} | ${receiptNote}`);
        return sendJson(res, 200, { ok: true, checkout_id: cid, txid: ck.txid, status: 'em_verificacao' });
      }

      // --- Top 3 Barbeiros Ranking (Mês & Ano — Mais Atendimentos & Destaque em Faturamento) ---
      if (pathname === '/api/rankings/barbers' && method === 'GET') {
        const now = new Date();
        const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const yr = `${now.getFullYear()}`;
        function queryTopBarbers(prefix, orderCol) {
          return db.prepare(`
            SELECT b.id, b.name, b.barber_code, b.avatar_url,
                   COUNT(s.id) AS period_cuts,
                   COALESCE(SUM(s.total_cents), 0) AS period_revenue_cents
            FROM sales s
            JOIN barbers b ON b.id = s.barber_id AND b.uid = s.uid
            WHERE s.uid = ? AND s.created_at LIKE ? AND b.active = 1
            GROUP BY b.id
            ORDER BY ${orderCol} DESC, period_revenue_cents DESC
            LIMIT 3
          `).all(uid, `${prefix}%`);
        }
        return sendJson(res, 200, {
          ok: true,
          month_label: ym,
          year_label: yr,
          month_cuts: queryTopBarbers(ym, 'period_cuts'),
          month_revenue: queryTopBarbers(ym, 'period_revenue_cents'),
          year_cuts: queryTopBarbers(yr, 'period_cuts'),
          year_revenue: queryTopBarbers(yr, 'period_revenue_cents')
        });
      }

      // --- 3D High-Relief Badges Summary (Barbers: 1-50 up to 10.000 cuts | Owner: R$1k/3k/5k/10k+) ---
      if (pathname === '/api/badges/summary' && method === 'GET') {
        const totalRevenueCents = db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS c FROM sales WHERE uid = ? AND payment_status = 'pago'").get(uid).c || 0;
        const totalCuts = db.prepare('SELECT COUNT(*) AS c FROM sales WHERE uid = ?').get(uid).c || 0;
        const ownerMilestones = [
          { id: 'visionario', title: 'Visionário', min_cents: 100000, icon: '/badges/badge-scissors.jpg', desc: 'R$ 1.000 em serviços sob sua gerência' },
          { id: 'conquistador', title: 'Conquistador', min_cents: 300000, icon: '/badges/badge-clipper.jpg', desc: 'R$ 3.000 em serviços sob sua gerência' },
          { id: 'economico', title: 'Econômico', min_cents: 500000, icon: '/badges/badge-comb-scissors.jpg', desc: 'R$ 5.000 em gestão eficiente' },
          { id: 'supernegociador', title: 'Supernegociador', min_cents: 1000000, icon: '/badges/badge-dollar.jpg', desc: 'R$ 10.000 em faturamento acumulado' },
          { id: 'decolagem', title: 'Decolagem Turbo', min_cents: 1800000, icon: '/badges/badge-rocket.svg', desc: 'R$ 18.000 em crescimento acelerado' },
          { id: 'lider_rede', title: 'Líder de Rede', min_cents: 2500000, icon: '/badges/badge-barber-pole.jpg', desc: 'R$ 25.000 em faturamento acumulado' },
          { id: 'forca_urso', title: 'Força de Urso', min_cents: 4000000, icon: '/badges/badge-bear.jpg', desc: 'R$ 40.000 em solidez financeira' },
          { id: 'garra_tigre', title: 'Garra de Tigre', min_cents: 6000000, icon: '/badges/badge-tiger.jpg', desc: 'R$ 60.000 em alta performance' },
          { id: 'fera_gestao', title: 'Fera da Gestão', min_cents: 8000000, icon: '/badges/badge-lion.jpg', desc: 'R$ 80.000 em faturamento acumulado' },
          { id: 'navalha_ouro', title: 'Precisão Máxima', min_cents: 10000000, icon: '/badges/badge-razor.jpg', desc: 'R$ 100.000 em serviços prestados' },
          { id: 'coroa_ouro', title: 'Coroa Real', min_cents: 18000000, icon: '/badges/badge-crown.jpg', desc: 'R$ 180.000 em faturamento acumulado' },
          { id: 'icone_ub', title: 'Ícone UltraBarber', min_cents: 25000000, icon: '/badges/badge-ultrabarber.png', desc: 'Marco supremo de excelência UltraBarber' }
        ].map((m) => ({ ...m, unlocked: totalRevenueCents >= m.min_cents }));

        const barberTiers = [
          { id: 'iniciante', title: 'Iniciante (1–50)', min_cuts: 1, icon: '/badges/badge-scissors.jpg' },
          { id: 'promissor', title: 'Promissor (100+)', min_cuts: 100, icon: '/badges/badge-clipper.jpg' },
          { id: 'profissional', title: 'Profissional (300+)', min_cuts: 300, icon: '/badges/badge-comb-scissors.jpg' },
          { id: 'especialista', title: 'Especialista (600+)', min_cuts: 600, icon: '/badges/badge-razor.jpg' },
          { id: 'foguete', title: 'Em Ascensão (1.000+)', min_cuts: 1000, icon: '/badges/badge-rocket.svg' },
          { id: 'mestre', title: 'Mestre (1.600+)', min_cuts: 1600, icon: '/badges/badge-barber-pole.jpg' },
          { id: 'urso', title: 'Força Bruta (2.200+)', min_cuts: 2200, icon: '/badges/badge-bear.jpg' },
          { id: 'tigre', title: 'Precisão Tigre (3.000+)', min_cuts: 3000, icon: '/badges/badge-tiger.jpg' },
          { id: 'fera_corte', title: 'Fera no Corte (4.000+)', min_cuts: 4000, icon: '/badges/badge-lion.jpg' },
          { id: 'cifrao', title: 'Elite Vendas (4.600+)', min_cuts: 4600, icon: '/badges/badge-dollar.jpg' },
          { id: 'lenda', title: 'Lenda (5.000+)', min_cuts: 5000, icon: '/badges/badge-crown.jpg' },
          { id: 'supremo', title: 'Supremo (10.000+)', min_cuts: 10000, icon: '/badges/badge-ultrabarber.png' }
        ];

        return sendJson(res, 200, {
          ok: true,
          owner_name: user.name,
          owner_role: user.role || 'dono',
          total_revenue_cents: totalRevenueCents,
          total_cuts: totalCuts,
          owner_badges: ownerMilestones,
          barber_tiers: barberTiers
        });
      }

      // --- Safe Bulk Client Import (CSV / vCard / Smart Text with Phone Validation & Deduplication) ---
      if (pathname === '/api/clients/import' && method === 'POST') {
        const body = await readJsonBody(req);
        const rows = Array.isArray(body.clients) ? body.clients.slice(0, 500) : [];
        if (!rows.length) return sendJson(res, 400, { error: 'Nenhum cliente válido enviado para importação.' });
        const existing = db.prepare('SELECT phone, name FROM clients WHERE uid = ? AND deleted_at IS NULL').all(uid);
        const existingPhones = new Set(existing.map((c) => String(c.phone || '').replace(/\D/g, '').slice(-8)).filter((p) => p.length >= 8));
        const ins = db.prepare('INSERT INTO clients (uid, client_code, name, phone, phone2, email, birthday, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)');
        let imported = 0;
        let skipped = 0;
        const ts = nowIso();
        for (const r of rows) {
          const name = cleanStr(r.name, 80);
          const phone = cleanStr(r.phone || '', 30);
          const digits = phone.replace(/\D/g, '');
          if (!name || (digits.length > 0 && (digits.length < 10 || /^(\d)\1+$/.test(digits)))) { skipped++; continue; }
          const key = digits.slice(-8);
          if (key.length >= 8 && existingPhones.has(key)) { skipped++; continue; }
          if (key.length >= 8) existingPhones.add(key);
          const code = `CLI-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          ins.run(uid, code, name, phone, cleanStr(r.phone2 || '', 30), cleanStr(r.email || '', 120).toLowerCase(), cleanStr(r.birthday || '', 10), 'Importado com segurança', ts);
          imported++;
        }
        return sendJson(res, 200, { ok: true, imported, skipped });
      }

      // --- LGPD & Google Play Mandatory In-App Account Deletion (10-Day Reversible Grace Period + Team Notice) ---
      if (pathname === '/api/auth/account' && method === 'DELETE') {
        if (user.role && user.role !== 'dono') return sendJson(res, 403, { error: 'Apenas o Gerente Principal pode excluir a conta.' });
        const body = await readJsonBody(req);
        if (!PC_DO_CRIADOR) {
          if (!verifySecret(String(body.password || ''), user.password_hash)) {
            return sendJson(res, 401, { error: 'Senha atual incorreta. Confirme sua senha para agendar a exclusão da conta.' });
          }
        }
        const deleteAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const ts = nowIso();
        db.prepare('UPDATE users SET deletion_scheduled_at = ? WHERE id = ?').run(deleteAt, uid);
        db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, read_flag, created_at) VALUES (?, 'security', ?, ?, 0, ?)")
          .run(uid, '⚠ Exclusão total agendada para 10 dias', `O Gerente Principal solicitou exclusão total da conta. Todos os barbeiros, filiais, sócios e subgerentes têm até ${deleteAt.slice(0, 10).split('-').reverse().join('/')} para imprimir comprovantes/extratos. O Gerente pode restaurar a conta antes desse prazo.`, ts);
        const units = db.prepare('SELECT id, name FROM shop_units WHERE uid = ? AND active = 1').all(uid);
        for (const u of units) {
          db.prepare("INSERT INTO branch_alerts (uid, unit_id, unit_name, actor_name, actor_role, area_label, read_flag, created_at) VALUES (?, ?, ?, ?, 'Gerente Principal', 'Exclusão de Conta (10 dias p/ imprimir comprovantes)', 0, ?)")
            .run(uid, u.id, u.name, user.name, ts);
        }
        logAudit(uid, user.email, 'SCHEDULE_ACCOUNT_DELETION', 'user', uid, `Exclusão reversível agendada para ${deleteAt}`);
        return sendJson(res, 200, { ok: true, scheduled_deletion: true, deletion_scheduled_at: deleteAt, grace_days: 10 });
      }

      if (pathname === '/api/auth/account/restore' && method === 'POST') {
        if (user.role && user.role !== 'dono') return sendJson(res, 403, { error: 'Apenas o Gerente Principal pode restaurar a conta.' });
        db.prepare("UPDATE users SET deletion_scheduled_at = '' WHERE id = ?").run(uid);
        logAudit(uid, user.email, 'RESTORE_ACCOUNT', 'user', uid, 'Exclusão cancelada e conta restaurada com 100% dos dados');
        return sendJson(res, 200, { ok: true, restored: true });
      }

      // --- Product Commissions (Checkbox per product, no 0% default, enumerated validation) ---
      if (pathname === '/api/inventory/commissions' && method === 'GET') {
        const items = db.prepare('SELECT id, name, sku, sale_cents AS sell_price_cents, commission_enabled, commission_pct FROM inventory WHERE uid = ? ORDER BY id ASC').all(uid);
        return sendJson(res, 200, { ok: true, items });
      }
      if (pathname === '/api/inventory/commissions' && method === 'PUT') {
        const body = await readJsonBody(req);
        const list = Array.isArray(body.items) ? body.items : [];
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          const enabled = Boolean(it.commission_enabled);
          const pct = toInt(it.commission_pct, 0);
          if (enabled && (pct <= 0 || pct > 100)) {
            return sendJson(res, 400, {
              error: `Revise o item #${i + 1} (${cleanStr(it.name || 'Produto', 60)}): informe uma porcentagem de comissão (1% a 100%) ou desmarque o item.`
            });
          }
        }
        const upd = db.prepare('UPDATE inventory SET commission_enabled = ?, commission_pct = ? WHERE id = ? AND uid = ?');
        for (const it of list) {
          const enabled = Boolean(it.commission_enabled);
          upd.run(enabled ? 1 : 0, enabled ? Math.max(1, Math.min(100, toInt(it.commission_pct, 0))) : 0, toInt(it.id, 0), uid);
        }
        logAudit(uid, `${user.name} (${user.role || 'dono'})`, 'UPDATE_PRODUCT_COMMISSIONS', 'inventory', 0, `Atualizou comissões de ${list.length} produto(s) usando senha autenticada`);
        return sendJson(res, 200, { ok: true });
      }

      // --- Appointment Pix Receipt Inspection ---
      const apptReceiptMatch = pathname.match(/^\/api\/appointments\/(\d+)\/receipt$/);
      if (apptReceiptMatch && method === 'GET') {
        const aid = Number(apptReceiptMatch[1]);
        const row = db.prepare('SELECT id, client_label, scheduled_at, price_cents, prepay_status, prepay_receipt, prepay_receipt_img FROM appointments WHERE id = ? AND uid = ?').get(aid, uid);
        if (!row) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
        return sendJson(res, 200, { ok: true, appointment: row });
      }

      // --- Partner Profit Distribution (Bruto vs Líquido + Optional Barber Commissions Deduction) ---
      if (pathname === '/api/finance/partner-distribution' && method === 'GET') {
        const s = db.prepare('SELECT profit_calc_basis, profit_deduct_commissions FROM shop_settings WHERE uid = ?').get(uid) || {};
        const basis = parsedUrl.searchParams.get('basis') || s.profit_calc_basis || 'liquido';
        const deductComm = parsedUrl.searchParams.has('deduct_commissions')
          ? parsedUrl.searchParams.get('deduct_commissions') !== '0'
          : (s.profit_deduct_commissions !== 0);
        const monthPrefix = cleanStr(parsedUrl.searchParams.get('month') || new Date().toISOString().slice(0, 7), 7);

        const grossCents = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM cash_entries WHERE uid = ? AND type = 'entrada' AND occurred_at LIKE ?").get(uid, `${monthPrefix}%`).c || 0;
        const expensesCents = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM cash_entries WHERE uid = ? AND type = 'saida' AND occurred_at LIKE ?").get(uid, `${monthPrefix}%`).c || 0;
        const commissionsCents = db.prepare("SELECT COALESCE(SUM(commission_cents), 0) AS c FROM sales WHERE uid = ? AND payment_status = 'pago' AND created_at LIKE ?").get(uid, `${monthPrefix}%`).c || 0;

        const baseBrutoCents = Math.max(0, grossCents - (deductComm ? commissionsCents : 0));
        const baseLiquidoCents = Math.max(0, grossCents - expensesCents - (deductComm ? commissionsCents : 0));
        const activeBaseCents = basis === 'bruto' ? baseBrutoCents : baseLiquidoCents;

        const partners = db.prepare('SELECT id, name, email, role, share_pct FROM partners WHERE uid = ? AND active = 1 ORDER BY id ASC').all(uid);
        const totalPartnerPct = partners.reduce((acc, p) => acc + (Number(p.share_pct) || 0), 0);
        const ownerPct = Math.max(0, Math.round((100 - totalPartnerPct) * 100) / 100);

        const rows = [
          {
            id: 0,
            name: `${user.name} (Dono Principal)`,
            role: 'dono',
            share_pct: ownerPct,
            before_expenses_cents: Math.round((baseBrutoCents * ownerPct) / 100),
            after_expenses_cents: Math.round((baseLiquidoCents * ownerPct) / 100),
            selected_payout_cents: Math.round((activeBaseCents * ownerPct) / 100)
          },
          ...partners.map((p) => {
            const pct = Math.max(0, Math.min(100, Number(p.share_pct) || 0));
            return {
              id: p.id,
              name: p.name,
              role: p.role,
              share_pct: pct,
              before_expenses_cents: Math.round((baseBrutoCents * pct) / 100),
              after_expenses_cents: Math.round((baseLiquidoCents * pct) / 100),
              selected_payout_cents: Math.round((activeBaseCents * pct) / 100)
            };
          })
        ];

        return sendJson(res, 200, {
          ok: true,
          month: monthPrefix,
          basis,
          deduct_commissions: deductComm,
          totals: {
            gross_cents: grossCents,
            expenses_cents: expensesCents,
            commissions_cents: commissionsCents,
            base_bruto_cents: baseBrutoCents,
            base_liquido_cents: baseLiquidoCents,
            active_base_cents: activeBaseCents
          },
          partners: rows
        });
      }

      // --- FILIAIS (SHOP UNITS) & REAL-TIME BRANCH AREA ALERTS ---
      if (pathname === '/api/units' && method === 'GET') {
        const units = db.prepare('SELECT * FROM shop_units WHERE uid = ? AND active = 1 ORDER BY id ASC').all(uid);
        const alertStmt = db.prepare('SELECT COUNT(*) AS c FROM branch_alerts WHERE uid = ? AND unit_id = ? AND read_flag = 0');
        const subStmt = db.prepare("SELECT id, name, email, role FROM partners WHERE uid = ? AND unit_id = ? AND active = 1");
        const isOwnerDesktop = PC_DO_CRIADOR;
        const planId = user.plan || 'free';
        const branchesUnlocked = isOwnerDesktop || ['pro', 'master', 'enterprise', 'empresas'].includes(planId) || (license && license.trial_active);
        const p = user.permissions || {};
        const allowedUnitIds = (user.role && user.role !== 'dono' && user.role !== 'socio_gerente')
          ? (Array.isArray(p.allowed_unit_ids) && p.allowed_unit_ids.length ? p.allowed_unit_ids.map(Number) : (user.unit_id ? [Number(user.unit_id)] : null))
          : null;
        return sendJson(res, 200, {
          ok: true,
          branches_unlocked: branchesUnlocked,
          user_role: user.role || 'dono',
          locked_unit_id: user.role === 'subgerente_local' ? (user.unit_id || null) : null,
          allowed_unit_ids: allowedUnitIds,
          units: units.map((u) => {
            const hasAccess = !allowedUnitIds || allowedUnitIds.includes(Number(u.id));
            return {
              ...u,
              has_access: hasAccess,
              locked: !hasAccess,
              unread_alerts: hasAccess ? (alertStmt.get(uid, u.id).c || 0) : 0,
              local_managers: subStmt.all(uid, u.id)
            };
          })
        });
      }

      const unitEnterMatch = pathname.match(/^\/api\/units\/(\d+)\/enter$/);
      if (unitEnterMatch && method === 'POST') {
        const targetId = Number(unitEnterMatch[1]);
        const unit = db.prepare('SELECT * FROM shop_units WHERE id = ? AND uid = ? AND active = 1').get(targetId, uid);
        if (!unit) return sendJson(res, 404, { error: 'Filial não encontrada.' });
        return sendJson(res, 200, { ok: true, unit, access_granted: true });
      }

      if (pathname === '/api/units' && method === 'POST') {
        if (user.role && user.role !== 'dono' && user.role !== 'socio') {
          return sendJson(res, 403, { error: 'Apenas o Dono / Gerente Principal pode criar novas filiais.' });
        }
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Informe o nome da filial.' });
        const count = db.prepare('SELECT COUNT(*) AS c FROM shop_units WHERE uid = ? AND active = 1').get(uid).c || 0;
        const unitCode = `FIL-${String(count + 1).padStart(2, '0')}`;
        const splitMode = body.split_mode === 'separate' ? 'separate' : 'fixed';
        const info = db.prepare(
          `INSERT INTO shop_units (uid, unit_code, name, address, phone, pix_key, barber_quota, split_mode, split_pct, split_services_pct, split_products_pct, active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        ).run(
          uid, unitCode, name, cleanStr(body.address || '', 180), cleanStr(body.phone || '', 30), cleanStr(body.pix_key || '', 100),
          Math.max(1, Math.min(30, toInt(body.barber_quota, 3))), splitMode,
          Math.max(0, Math.min(100, Number(body.split_pct) || 30)),
          Math.max(0, Math.min(100, Number(body.split_services_pct) || 30)),
          Math.max(0, Math.min(100, Number(body.split_products_pct) || 10)),
          nowIso()
        );
        const created = db.prepare('SELECT * FROM shop_units WHERE id = ?').get(Number(info.lastInsertRowid));
        logAudit(uid, `${user.name} (${user.role || 'dono'})`, 'CREATE_UNIT', 'shop_unit', created.id, `Filial criada: ${name} (${unitCode})`);
        return sendJson(res, 201, { ok: true, unit: created });
      }

      const unitNotifyMatch = pathname.match(/^\/api\/units\/(\d+)\/notify-change$/);
      if (unitNotifyMatch && method === 'POST') {
        const unitId = Number(unitNotifyMatch[1]);
        const unit = db.prepare('SELECT * FROM shop_units WHERE id = ? AND uid = ? AND active = 1').get(unitId, uid);
        if (!unit) return sendJson(res, 404, { error: 'Filial não encontrada.' });
        const body = await readJsonBody(req);
        const areaLabel = cleanStr(body.area_label || 'Configurações', 80);
        const actorRoleLabel = user.role === 'subgerente_geral' ? 'Subgerente Geral' : user.role === 'subgerente_local' ? 'Subgerente Local' : user.role === 'socio' ? 'Sócio' : 'Gerente Principal';
        const ts = nowIso();
        db.prepare('INSERT INTO branch_alerts (uid, unit_id, unit_name, actor_name, actor_role, area_label, read_flag, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
          .run(uid, unitId, unit.name, user.name, actorRoleLabel, areaLabel, ts);
        logAudit(uid, `${user.name} (${actorRoleLabel})`, 'BRANCH_AREA_CHANGE', 'shop_unit', unitId, `Alteração em ${areaLabel} na filial ${unit.name}`);
        return sendJson(res, 201, { ok: true, unit_name: unit.name, area_label: areaLabel, actor_role: actorRoleLabel });
      }

      const unitAlertsMatch = pathname.match(/^\/api\/units\/(\d+)\/alerts$/);
      if (unitAlertsMatch && method === 'GET') {
        const unitId = Number(unitAlertsMatch[1]);
        const rows = db.prepare('SELECT * FROM branch_alerts WHERE uid = ? AND unit_id = ? ORDER BY id DESC LIMIT 20').all(uid, unitId);
        return sendJson(res, 200, { ok: true, alerts: rows });
      }
      const unitAlertsReadMatch = pathname.match(/^\/api\/units\/(\d+)\/alerts\/read$/);
      if (unitAlertsReadMatch && method === 'POST') {
        const unitId = Number(unitAlertsReadMatch[1]);
        db.prepare('UPDATE branch_alerts SET read_flag = 1 WHERE uid = ? AND unit_id = ?').run(uid, unitId);
        return sendJson(res, 200, { ok: true });
      }

      const unitDelMatch = pathname.match(/^\/api\/units\/(\d+)$/);
      if (unitDelMatch && method === 'DELETE') {
        if (user.role && user.role !== 'dono') {
          return sendJson(res, 403, { error: 'Apenas o Dono / Gerente Principal pode desativar filiais.' });
        }
        db.prepare('UPDATE shop_units SET active = 0 WHERE id = ? AND uid = ?').run(Number(unitDelMatch[1]), uid);
        return sendJson(res, 200, { ok: true });
      }

      // --- Partners / Managers (Sócios & Gerentes com senha própria, código pessoal imutável + vínculo de filial) ---
      if (pathname === '/api/auth/change-my-password' && method === 'POST') {
        const body = await readJsonBody(req);
        const oldPwd = String(body.old_password || '');
        const newPwd = String(body.new_password || '');
        if (newPwd.length < 6) return sendJson(res, 400, { error: 'A nova senha deve ter pelo menos 6 caracteres.' });
        if (user.partner_id) {
          const pRow = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(user.partner_id, uid);
          if (!pRow || !verifySecret(oldPwd, pRow.password_hash)) {
            return sendJson(res, 401, { error: 'Senha atual incorreta.' });
          }
          db.prepare('UPDATE partners SET password_hash = ? WHERE id = ?').run(hashSecret(newPwd), pRow.id);
          logAudit(uid, `${pRow.name} (${pRow.role})`, 'PARTNER_SELF_PWD_CHANGE', 'partner', pRow.id, 'Alteração da própria senha (código/nome/e-mail mantidos bloqueados)');
          return sendJson(res, 200, { ok: true, message: 'Sua senha foi alterada com sucesso!' });
        }
        const uRow = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
        if (!uRow || !verifySecret(oldPwd, uRow.password_hash)) return sendJson(res, 401, { error: 'Senha atual incorreta.' });
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashSecret(newPwd), uid);
        return sendJson(res, 200, { ok: true, message: 'Senha do Gerente atualizada com sucesso!' });
      }

      // --- DAILY / MONTHLY / ANNUAL CASH CLOSING (Manual + Automático) ---
      if (pathname === '/api/cash/auto-close-config' && method === 'PUT') {
        const body = await readJsonBody(req);
        const enabled = body.enabled ? 1 : 0;
        const period = ['day', 'month', 'year'].includes(body.period) ? body.period : 'day';
        const dayOfMonth = Math.max(1, Math.min(28, toInt(body.day_of_month, 1)));
        db.prepare('UPDATE shop_settings SET auto_cash_close = ?, auto_cash_close_period = ?, auto_cash_close_day = ?, updated_at = ? WHERE uid = ?')
          .run(enabled, period, dayOfMonth, nowIso(), uid);
        const label = period === 'year' ? 'Anual (dia 01/01)' : (period === 'month' ? `Mensal (dia ${dayOfMonth})` : 'Diário');
        return sendJson(res, 200, { ok: true, enabled: Boolean(enabled), period, day_of_month: dayOfMonth, message: enabled ? `✅ Fechamento de caixa automático ${label} ligado!` : 'Fechamento automático desativado (modo manual).' });
      }

      if (pathname === '/api/clients/send-message' && method === 'POST') {
        const body = await readJsonBody(req);
        const cid = toInt(body.client_id, 0);
        const mode = cleanStr(body.mode || 'other', 20);
        const msgText = cleanStr(body.message || '', 600);
        const cli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(cid, uid);
        if (!cli) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        if (!msgText) return sendJson(res, 400, { error: 'Digite a mensagem antes de enviar.' });
        const shopRow = db.prepare('SELECT whatsapp_webhook_url, whatsapp_cloud_token, whatsapp_phone_id, shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        const digits = String(cli.phone || '').replace(/\D/g, '');
        const fullPhone = digits.length >= 10 ? (digits.startsWith('55') ? digits : '55' + digits) : '';
        let directSent = false;
        let deliveryFailed = false;
        let deliveryNote = '';
        // 1) Official Meta WhatsApp Business Cloud API (if configured)
        if (shopRow.whatsapp_cloud_token && shopRow.whatsapp_phone_id && fullPhone) {
          try {
            const r = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(shopRow.whatsapp_phone_id)}/messages`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopRow.whatsapp_cloud_token}` },
              body: JSON.stringify({ messaging_product: 'whatsapp', to: fullPhone, type: 'text', text: { body: msgText } }),
              signal: AbortSignal.timeout(7000)
            });
            directSent = r.ok;
            if (!r.ok) { deliveryFailed = true; deliveryNote = `Cloud API HTTP ${r.status}`; }
          } catch { deliveryFailed = true; deliveryNote = 'Cloud API timeout'; }
        }
        // 2) Custom Webhook / Evolution / Z-API (if configured and not yet sent)
        if (!directSent && shopRow.whatsapp_webhook_url && /^https?:\/\//i.test(shopRow.whatsapp_webhook_url)) {
          try {
            const r = await fetch(shopRow.whatsapp_webhook_url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ event: `client_msg_${mode}`, client_name: cli.name, phone: fullPhone || cli.phone, message: msgText }),
              signal: AbortSignal.timeout(6000)
            });
            directSent = r.ok;
            if (!r.ok) { deliveryFailed = true; deliveryNote = `Webhook HTTP ${r.status}`; }
          } catch { deliveryFailed = true; deliveryNote = 'Webhook timeout'; }
        }
        const ts = nowIso();
        if (deliveryFailed) {
          db.prepare("INSERT INTO owner_alerts (uid, kind, title, details, read_flag, created_at) VALUES (?, 'security', ?, ?, 0, ?)")
            .run(uid, `⚠ Falha no envio automático WhatsApp (${cli.name})`, `Não houve confirmação de entrega (${deliveryNote}). Verifique sua API/Webhook em Configurações.`, ts);
        }
        const waUrl = fullPhone ? `https://wa.me/${fullPhone}?text=${encodeURIComponent(msgText)}` : '';
        logAudit(uid, `${user.name || user.email} [${shopRow.shop_access_code || 'GERENTE'}]`, 'CLIENT_MESSAGE', 'client', cid, `Mensagem (${mode}) para ${cli.name} [${directSent ? 'ENTREGUE AUTO' : (deliveryFailed ? 'FALHA API' : 'LINK PRONTO')}]: ${msgText.slice(0, 80)}`);
        return sendJson(res, 200, {
          ok: true,
          direct_sent: directSent,
          delivery_failed: deliveryFailed,
          whatsapp_url: waUrl,
          message: directSent
            ? `✅ Mensagem enviada e confirmada automaticamente para ${cli.name}!`
            : (deliveryFailed ? `⚠ A API do WhatsApp falhou (${deliveryNote}) — alerta registrado no sininho. Você pode enviar pelo botão rápido.` : `✅ Mensagem registrada para ${cli.name}! Conecte a API do WhatsApp em Configurações (3 passos) para envio 100% automático.`)
        });
      }

      // Barber email change requiring BOTH Manager password AND Barber PIN/password
      const barberEmailChangeMatch = pathname.match(/^\/api\/barbers\/(\d+)\/change-email$/);
      if (barberEmailChangeMatch && method === 'PUT') {
        const bid = Number(barberEmailChangeMatch[1]);
        const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(bid, uid);
        if (!barber) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        const body = await readJsonBody(req);
        const newEmail = cleanStr(body.new_email || '', 120).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(newEmail)) return sendJson(res, 400, { error: 'Informe um e-mail válido.' });
        if (!verifySecret(String(body.manager_password || ''), user.password_hash)) {
          return sendJson(res, 403, { error: 'Senha do Gerente incorreta.' });
        }
        if (!verifySecret(String(body.barber_password || ''), barber.pin_hash)) {
          return sendJson(res, 403, { error: 'Para alterar o e-mail do barbeiro, é obrigatória também a senha/PIN do próprio barbeiro.' });
        }
        db.prepare('UPDATE barbers SET email = ? WHERE id = ? AND uid = ?').run(newEmail, bid, uid);
        logAudit(uid, `${user.name || user.email}`, 'CHANGE_BARBER_EMAIL', 'barber', bid, `E-mail do barbeiro ${barber.name} alterado para ${newEmail} (confirmado com senha do gerente + senha do barbeiro)`);
        return sendJson(res, 200, { ok: true, message: `✅ E-mail de ${barber.name} atualizado com dupla confirmação!` });
      }

      // Manager Undo Partner Edit (restores previous snapshot & logs permanently who made and who undid it)
      const undoAuditMatch = pathname.match(/^\/api\/audit-logs\/(\d+)\/undo$/);
      if (undoAuditMatch && method === 'POST') {
        if (user.partner_id) return sendJson(res, 403, { error: 'Apenas o Gerente Principal pode desfazer edições.' });
        const aid = Number(undoAuditMatch[1]);
        const row = db.prepare('SELECT * FROM audit_logs WHERE id = ? AND uid = ?').get(aid, uid);
        if (!row || !row.prev_snapshot_json) return sendJson(res, 404, { error: 'Registro anterior não disponível para reversão.' });
        const snap = JSON.parse(row.prev_snapshot_json);
        if (row.entity_type === 'partner' && snap.id) {
          db.prepare('UPDATE partners SET name = ?, phone = ?, role = ?, share_pct = ?, permissions_json = ? WHERE id = ? AND uid = ?')
            .run(snap.name, snap.phone || '', snap.role, Number(snap.share_pct || 0), snap.permissions_json || '{}', snap.id, uid);
          const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
          logAudit(uid, `${user.name || user.email} [${shopRow.shop_access_code || 'GERENTE'}]`, 'UNDO_PARTNER_EDIT', 'partner', snap.id, `Desfez edição feita em ${row.created_at} por ${row.actor} (registro #${aid})`);
          return sendJson(res, 200, { ok: true, message: '↩ Edição revertida com sucesso e registrada no histórico permanente!' });
        }
        return sendJson(res, 400, { error: 'Este tipo de registro não suporta reversão automática.' });
      }

      if (pathname === '/api/cash/closing-summary' && method === 'GET') {
        const period = ['day', 'month', 'year'].includes(parsedUrl.searchParams.get('period')) ? parsedUrl.searchParams.get('period') : 'day';
        const rawDate = cleanStr(parsedUrl.searchParams.get('date') || localDateStr(), 12);
        const prefix = period === 'year' ? rawDate.slice(0, 4) : (period === 'month' ? rawDate.slice(0, 7) : rawDate.slice(0, 10));
        const targetDate = prefix;
        const paidSales = db.prepare(`
          SELECT s.*, b.name AS barber_name, b.barber_code, c.name AS client_name
          FROM sales s
          LEFT JOIN barbers b ON b.id = s.barber_id
          LEFT JOIN clients c ON c.id = s.client_id
          WHERE s.uid = ? AND s.payment_status = 'pago' AND COALESCE(s.paid_at, s.created_at) LIKE ?
          ORDER BY s.id DESC
        `).all(uid, `${prefix}%`);

        const byMethod = { dinheiro: 0, pix: 0, cartao_debito: 0, cartao_credito: 0, outros: 0 };
        let dailyPaidSalesCents = 0;
        let fiadoReceivedTodayCents = 0;
        const fiadoReceivedItems = [];
        const crossDayFinalizedItems = [];
        const byBarberMap = {};

        for (const s of paidSales) {
          const amt = Number(s.total_cents || 0);
          const m = VALID_PAY_METHODS.includes(s.payment_method) ? s.payment_method : 'outros';
          byMethod[m] = (byMethod[m] || 0) + amt;
          const createdDay = String(s.created_at || '').slice(0, 10);
          if (createdDay && createdDay !== targetDate) {
            fiadoReceivedTodayCents += amt;
            fiadoReceivedItems.push({ id: s.id, client_name: s.client_name || s.client_label || 'Cliente', origin_date: createdDay, amount_cents: amt, method: m });
            crossDayFinalizedItems.push({ id: s.id, client_name: s.client_name || s.client_label || 'Cliente', origin_date: createdDay, amount_cents: amt, method: m });
          } else {
            dailyPaidSalesCents += amt;
          }
          const bKey = s.barber_name || 'Barbearia';
          if (!byBarberMap[bKey]) byBarberMap[bKey] = { barber_name: bKey, count: 0, total_cents: 0 };
          byBarberMap[bKey].count += 1;
          byBarberMap[bKey].total_cents += amt;
        }

        const fiadoNewRows = db.prepare(`
          SELECT s.id, s.total_cents, s.client_label, c.name AS client_name, s.due_date, s.created_at
          FROM sales s LEFT JOIN clients c ON c.id = s.client_id
          WHERE s.uid = ? AND s.payment_status = 'pendente' AND s.created_at LIKE ?
          ORDER BY s.id DESC
        `).all(uid, `${prefix}%`);
        const fiadoNewTodayCents = fiadoNewRows.reduce((acc, r) => acc + Number(r.total_cents || 0), 0);

        const cashRows = db.prepare("SELECT * FROM cash_entries WHERE uid = ? AND COALESCE(occurred_at, created_at) LIKE ? AND sale_id IS NULL AND appointment_id IS NULL").all(uid, `${prefix}%`);
        const manualInCents = cashRows.filter((e) => (e.type || e.entry_type) === 'entrada').reduce((a, b) => a + Number(b.amount_cents || 0), 0);
        const manualOutCents = cashRows.filter((e) => (e.type || e.entry_type) === 'saida').reduce((a, b) => a + Number(b.amount_cents || 0), 0);

        const payoutsRows = db.prepare('SELECT amount_cents FROM commission_payouts WHERE uid = ? AND paid_at LIKE ?').all(uid, `${prefix}%`);
        const payoutsCents = payoutsRows.reduce((a, b) => a + Number(b.amount_cents || 0), 0);

        const unfinalizedRows = db.prepare(`
          SELECT a.id, a.client_label, a.scheduled_at, a.price_cents, s.name AS service_name, b.name AS barber_name
          FROM appointments a
          LEFT JOIN services s ON s.id = a.service_id
          LEFT JOIN barbers b ON b.id = a.barber_id
          WHERE a.uid = ? AND a.status IN ('agendado','confirmado','em_execucao') AND a.scheduled_at LIKE ?
          ORDER BY a.scheduled_at ASC
        `).all(uid, `${prefix}%`);

        const totalInCents = dailyPaidSalesCents + fiadoReceivedTodayCents + manualInCents;
        const totalOutCents = manualOutCents + payoutsCents;
        const netCashCents = totalInCents - totalOutCents;

        const existingClose = db.prepare('SELECT * FROM cash_closings WHERE uid = ? AND closing_date = ?').get(uid, targetDate);
        const yDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        const ySalesCnt = db.prepare("SELECT COUNT(*) AS c FROM sales WHERE uid = ? AND substr(created_at, 1, 10) = ?").get(uid, yDate).c;
        const yClosed = db.prepare('SELECT id FROM cash_closings WHERE uid = ? AND closing_date = ?').get(uid, yDate);
        const autoCfg = db.prepare('SELECT auto_cash_close, auto_cash_close_period, auto_cash_close_day FROM shop_settings WHERE uid = ?').get(uid) || {};

        return sendJson(res, 200, {
          ok: true,
          period,
          date: targetDate,
          auto_config: {
            enabled: Number(autoCfg.auto_cash_close) === 1,
            period: autoCfg.auto_cash_close_period || 'day',
            day_of_month: Number(autoCfg.auto_cash_close_day || 1)
          },
          summary: {
            sales_count: paidSales.length,
            daily_paid_sales_cents: dailyPaidSalesCents,
            fiado_received_today_cents: fiadoReceivedTodayCents,
            fiado_received_items: fiadoReceivedItems,
            fiado_new_today_cents: fiadoNewTodayCents,
            fiado_new_items: fiadoNewRows,
            manual_in_cents: manualInCents,
            manual_out_cents: manualOutCents,
            payouts_cents: payoutsCents,
            total_in_cents: totalInCents,
            total_out_cents: totalOutCents,
            net_cash_cents: netCashCents,
            by_method: byMethod,
            by_barber: Object.values(byBarberMap),
            unfinalized_items: unfinalizedRows,
            cross_day_finalized_items: crossDayFinalizedItems,
            already_closed: Boolean(existingClose),
            closed_at: existingClose ? existingClose.created_at : null,
            closed_by: existingClose ? `${existingClose.closed_by_name} (${existingClose.closed_by_code})` : null,
            unclosed_yesterday: Boolean(ySalesCnt > 0 && !yClosed),
            yesterday_date: yDate
          }
        });
      }

      if (pathname === '/api/cash/close' && method === 'POST') {
        const body = await readJsonBody(req);
        const targetDate = cleanStr(body.date || localDateStr(), 12);
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        const actorCode = user.partner_id ? `EQP-${String(user.partner_id).padStart(4, '0')}` : (shopRow.shop_access_code || 'GERENTE');
        const ts = nowIso();
        db.prepare(`
          INSERT INTO cash_closings (uid, closing_date, summary_json, closed_by_name, closed_by_code, auto_closed, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(uid, closing_date) DO UPDATE SET summary_json = EXCLUDED.summary_json, closed_by_name = EXCLUDED.closed_by_name, closed_by_code = EXCLUDED.closed_by_code, created_at = EXCLUDED.created_at
        `).run(uid, targetDate, JSON.stringify(body.summary || {}).slice(0, 12000), user.name || 'Gerente', actorCode, body.auto_closed ? 1 : 0, ts);
        logAudit(uid, `${user.name || user.email} [${actorCode}]`, 'CASH_CLOSE', 'cash', 0, `Fechamento de caixa do dia ${targetDate} confirmado (efetivado por sessão/senha)`);
        return sendJson(res, 200, { ok: true, message: `✅ Fechamento de caixa de ${targetDate.split('-').reverse().join('/')} salvo e registrado no histórico permanente!` });
      }

      // --- PERMANENT NON-DELETABLE AUDIT LOGS (Categorized + Self-Account Visibility) ---
      if (pathname === '/api/audit-logs' && method === 'GET') {
        const cat = cleanStr(parsedUrl.searchParams.get('category') || 'all', 20).toLowerCase();
        const isOwner = !user.partner_id;
        const canSeeAll = isOwner || Boolean(user.permissions && user.permissions.audit_log_view);
        let rows = db.prepare('SELECT * FROM audit_logs WHERE uid = ? ORDER BY id DESC LIMIT 200').all(uid);
        if (!canSeeAll) {
          const myEmail = String(user.email || '').toLowerCase();
          const myName = String(user.name || '').toLowerCase();
          rows = rows.filter((r) => String(r.details || '').toLowerCase().includes(myEmail) || String(r.details || '').toLowerCase().includes(myName) || String(r.actor || '').toLowerCase().includes(myEmail));
        }
        const classify = (r) => {
          const act = String(r.action || '').toUpperCase();
          if (/CASH|PAYOUT|SALE|FINANC|REFUND|CLOSE/.test(act)) return 'finance';
          if (/PIN|PASSWORD|PWD|RECOVER|RESET|LOGIN|REVOKE|EMAIL/.test(act)) return 'security';
          return 'records';
        };
        const enriched = rows.map((r) => ({ ...r, category: classify(r) }));
        const filtered = cat === 'all' ? enriched : enriched.filter((r) => r.category === cat);
        return sendJson(res, 200, { ok: true, can_see_all: canSeeAll, logs: filtered });
      }

      const partnerEditMatch = pathname.match(/^\/api\/partners\/(\d+)$/);
      if (partnerEditMatch && method === 'PUT') {
        const pid = Number(partnerEditMatch[1]);
        const curP = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(pid, uid);
        if (!curP) return sendJson(res, 404, { error: 'Sócio/Subgerente não encontrado.' });
        const body = await readJsonBody(req);
        const name = cleanStr(body.name || curP.name, 80);
        const phone = cleanStr(body.phone ?? curP.phone, 30);
        const role = ['gerente', 'subgerente_local', 'subgerente_geral', 'socio', 'socio_gerente', 'caixa'].includes(body.role) ? body.role : curP.role;
        const sharePct = body.share_pct !== undefined ? Math.max(0, Math.min(100, Number(body.share_pct) || 0)) : curP.share_pct;
        let curPerms = {};
        try { curPerms = JSON.parse(curP.permissions_json || '{}'); } catch {}
        const nextPerms = {
          ...curPerms,
          ...(body.permissions || {}),
          audit_log_view: Boolean(body.permissions?.audit_log_view ?? curPerms.audit_log_view)
        };
        const prevSnap = JSON.stringify({
          id: curP.id,
          name: curP.name,
          phone: curP.phone || '',
          role: curP.role,
          share_pct: Number(curP.share_pct || 0),
          permissions_json: curP.permissions_json || '{}'
        });
        db.prepare('UPDATE partners SET name = ?, phone = ?, role = ?, share_pct = ?, permissions_json = ? WHERE id = ? AND uid = ?')
          .run(name, phone, role, sharePct, JSON.stringify(nextPerms), pid, uid);
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        db.prepare('INSERT INTO audit_logs (uid, actor, action, entity_type, entity_id, details, prev_snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid, `${user.name || user.email} [${shopRow.shop_access_code || 'GERENTE'}]`, 'UPDATE_PARTNER', 'partner', pid, `Cadastro de ${name} (${curP.email}) editado (cargo: ${role}, efetivado por sessão/senha)`, prevSnap, nowIso());
        return sendJson(res, 200, { ok: true, message: '✅ Dados do sócio/subgerente atualizados (código único mantido inalterado).' });
      }

      const partnerResendCodeMatch = pathname.match(/^\/api\/partners\/(\d+)\/resend-code$/);
      if (partnerResendCodeMatch && method === 'POST') {
        const pid = Number(partnerResendCodeMatch[1]);
        const partner = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(pid, uid);
        if (!partner) return sendJson(res, 404, { error: 'Sócio/Subgerente não encontrado.' });
        const body = await readJsonBody(req);
        const viaEmail = body.via_email !== false;
        const prefix = String(partner.role || '').startsWith('subgerente') ? 'SUB' : (partner.role === 'caixa' ? 'CXA' : 'SOC');
        const permanentCode = `${prefix}-${String(partner.id).padStart(4, '0')}`;
        const shopRow = db.prepare('SELECT shop_name, shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        let emailSent = false;
        if (viaEmail && partner.email) {
          const proto = String(req.headers['x-forwarded-proto'] || (process.env.VERCEL === '1' ? 'https' : 'http')).split(',')[0].trim();
          const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || 'ultrabarber-oficial.vercel.app').split(',')[0].trim();
          const mailRes = await sendWelcomeVerificationEmail(partner.email, partner.name, shopRow.shop_name || user.shop_name, permanentCode, `${proto}://${hostHdr}/`);
          emailSent = Boolean(mailRes.ok);
        }
        const digits = String(partner.phone || '').replace(/\D/g, '');
        const waMsg = `Olá ${partner.name}! Reenviando seu Código Único permanente de acesso na *${shopRow.shop_name || user.shop_name}*: *${permanentCode}* (use junto com seu e-mail ${partner.email} e sua senha pessoal).`;
        const waUrl = digits.length >= 10 ? `https://wa.me/${digits.startsWith('55') ? digits : '55' + digits}?text=${encodeURIComponent(waMsg)}` : '';
        logAudit(uid, `${user.name || user.email} [${shopRow.shop_access_code || 'GERENTE'}]`, 'RESEND_PARTNER_CODE', 'partner', pid, `Código permanente ${permanentCode} reenviado para ${partner.name} (${partner.email})`);
        return sendJson(res, 200, { ok: true, permanent_code: permanentCode, email_sent: emailSent, whatsapp_url: waUrl, message: `Código permanente (${permanentCode}) pronto para envio!` });
      }

      if (pathname === '/api/partners' && method === 'GET') {
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        const rows = db.prepare('SELECT id, name, email, phone, role, permissions_json, share_pct, unit_id, pwd_reset_requested_at, active, created_at FROM partners WHERE uid = ? AND active = 1 ORDER BY id DESC').all(uid);
        return sendJson(res, 200, {
          shop_access_code: shopRow.shop_access_code || '',
          partners: rows.map((r) => {
            let permissions = {};
            try { permissions = JSON.parse(r.permissions_json || '{}'); } catch {}
            const prefix = String(r.role || '').startsWith('subgerente') ? 'SUB' : (r.role === 'caixa' ? 'CXA' : 'SOC');
            const partner_code = `${prefix}-${String(r.id).padStart(4, '0')}`;
            return { ...r, partner_code, permissions };
          })
        });
      }

      if (pathname === '/api/partners' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        const email = cleanStr(body.email, 120).toLowerCase();
        const phone = cleanStr(body.phone || '', 30);
        const role = ['gerente', 'subgerente_local', 'subgerente_geral', 'socio', 'socio_gerente', 'caixa'].includes(body.role) ? body.role : 'socio';
        const allowedUnitIds = Array.isArray(body.allowed_unit_ids)
          ? body.allowed_unit_ids.map((x) => toInt(x, 0)).filter((x) => x > 0)
          : (Array.isArray(body.permissions?.allowed_unit_ids) ? body.permissions.allowed_unit_ids.map((x) => toInt(x, 0)).filter((x) => x > 0) : []);
        const unitId = allowedUnitIds.length ? allowedUnitIds[0] : (role === 'subgerente_local' ? (toInt(body.unit_id, 0) || null) : null);
        const sharePct = Math.max(0, Math.min(100, Number(body.share_pct) || 0));
        const generatedPwd = !body.password || String(body.password).trim().length < 6;
        const password = generatedPwd ? `UB${crypto.randomInt(100000, 999999)}` : String(body.password);
        if (!name || !email || !email.includes('@')) {
          return sendJson(res, 400, { error: 'Informe nome e e-mail válido para o sócio/subgerente.' });
        }
        if (email === String(user.email || '').toLowerCase() && String(role).startsWith('subgerente')) {
          return sendJson(res, 400, { error: 'Você já é o Gerente Principal desta barbearia (cargo máximo). Para atuar como barbeiro, cadastre-se na aba Barbeiros; para indicar sociedade, escolha Sócio-Gerente.' });
        }
        const existsSameShop = db.prepare('SELECT id FROM partners WHERE uid = ? AND lower(email) = ? AND active = 1').get(uid, email);
        if (existsSameShop) return sendJson(res, 409, { error: 'Este e-mail já está ativo como sócio/subgerente/caixa nesta barbearia.' });
        const perms = role === 'socio_gerente' && body.full_access !== false
          ? { caixa: true, caixa_entrada: true, caixa_saida: true, caixa_auth_mode: 'direta', estoque: true, cadastros: true, config: true, clientes_delete: true, allowed_unit_ids: allowedUnitIds }
          : {
              caixa: body.permissions?.caixa !== undefined ? Boolean(body.permissions.caixa) : (role === 'caixa'),
              caixa_entrada: body.permissions?.caixa_entrada !== undefined ? Boolean(body.permissions.caixa_entrada) : (role === 'caixa'),
              caixa_saida: Boolean(body.permissions?.caixa_saida),
              caixa_auth_mode: body.permissions?.caixa_auth_mode === 'direta' ? 'direta' : 'senha',
              estoque: Boolean(body.permissions?.estoque),
              cadastros: Boolean(body.permissions?.cadastros),
              config: Boolean(body.permissions?.config),
              clientes_delete: Boolean(body.permissions?.clientes_delete),
              allowed_unit_ids: allowedUnitIds
            };
        const ts = nowIso();
        const revokedSame = db.prepare('SELECT id FROM partners WHERE lower(email) = ? AND uid = ? AND active = 0').get(email, uid);
        let pid;
        if (revokedSame) {
          db.prepare('UPDATE partners SET name = ?, phone = ?, role = ?, permissions_json = ?, share_pct = ?, unit_id = ?, password_hash = ?, pwd_reset_requested_at = \'\', active = 1, created_at = ? WHERE id = ?')
            .run(name, phone, role, JSON.stringify(perms), sharePct, unitId, hashSecret(password), ts, revokedSame.id);
          pid = revokedSame.id;
        } else {
          const info = db.prepare('INSERT INTO partners (uid, name, email, phone, role, permissions_json, share_pct, unit_id, password_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
            .run(uid, name, email, phone, role, JSON.stringify(perms), sharePct, unitId, hashSecret(password), ts);
          pid = Number(info.lastInsertRowid);
        }
        const shopRow = db.prepare('SELECT shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        return sendJson(res, 201, { ok: true, id: pid, name, email, phone, role, share_pct: sharePct, permissions: perms, shop_access_code: shopRow.shop_access_code || '' });
      }

      const partnerResetMatch = pathname.match(/^\/api\/partners\/(\d+)\/reset-password$/);
      if (partnerResetMatch && method === 'POST') {
        const pid = Number(partnerResetMatch[1]);
        const partner = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(pid, uid);
        if (!partner) return sendJson(res, 404, { error: 'Sócio não encontrado.' });
        const newPwd = `UB${crypto.randomInt(100000, 999999)}`;
        db.prepare("UPDATE partners SET password_hash = ?, pwd_reset_requested_at = '' WHERE id = ? AND uid = ?").run(hashSecret(newPwd), pid, uid);
        db.prepare('DELETE FROM sessions WHERE partner_id = ? AND uid = ?').run(pid, uid);
        const shopRow = db.prepare('SELECT shop_name, shop_access_code FROM shop_settings WHERE uid = ?').get(uid) || {};
        logAudit(uid, user.email, 'RESET_PARTNER_PASSWORD', 'partner', pid, `Nova senha gerada para ${partner.name} (anterior cancelada automaticamente)`);
        const waMsg = `Olá ${partner.name}! Sua nova senha exclusiva de acesso como sócio na *${shopRow.shop_name || user.shop_name}* foi gerada (a anterior foi cancelada).\nCódigo da Barbearia: *${shopRow.shop_access_code}*\nE-mail: ${partner.email}\nNova Senha: *${newPwd}*`;
        return sendJson(res, 200, {
          ok: true,
          partner_id: pid,
          new_password: newPwd,
          shop_access_code: shopRow.shop_access_code || '',
          whatsapp_url: formatWaLink(partner.phone, waMsg)
        });
      }

      const partnerPutMatch = pathname.match(/^\/api\/partners\/(\d+)$/);
      if (partnerPutMatch && method === 'PUT') {
        const pid = Number(partnerPutMatch[1]);
        const partner = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(pid, uid);
        if (!partner) return sendJson(res, 404, { error: 'Sócio não encontrado.' });
        const body = await readJsonBody(req);
        const sharePct = body.share_pct !== undefined ? Math.max(0, Math.min(100, Number(body.share_pct) || 0)) : partner.share_pct;
        db.prepare('UPDATE partners SET share_pct = ? WHERE id = ? AND uid = ?').run(sharePct, pid, uid);
        return sendJson(res, 200, { ok: true, id: pid, share_pct: sharePct });
      }

      if (pathname.startsWith('/api/partners/') && method === 'DELETE') {
        const pid = toInt(pathname.split('/')[3], 0);
        if (pid > 0) {
          db.prepare('UPDATE partners SET active = 0 WHERE id = ? AND uid = ?').run(pid, uid);
          db.prepare('DELETE FROM sessions WHERE partner_id = ? AND uid = ?').run(pid, uid);
        }
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: 'API_ENDPOINT_NOT_FOUND' });
    }

    if (method === 'GET' || method === 'HEAD') return serveStatic(req, res, pathname);
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    const rawMsg = String((err && err.message) || 'INTERNAL_SERVER_ERROR');
    if (/NOT NULL constraint failed|FOREIGN KEY constraint failed|SQLITE_CONSTRAINT/i.test(rawMsg)) {
      return sendJson(res, 400, {
        error: 'Faltam dados obrigatórios para concluir esta ação. Verifique se o nome do cliente, o profissional e o horário estão preenchidos corretamente e tente novamente.'
      });
    }
    return sendJson(res, status, { error: rawMsg });
  }
}

const server = http.createServer((req, res) => {
  const pathname = String(req.url || '').split('?')[0];
  if (cloudStore && pathname.startsWith('/api/')) return cloudStore.handle(req, res, handleRequest, MAX_BODY_BYTES);
  return handleRequest(req, res);
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`UltraBarber v${APP_VERSION} online em http://${HOST}:${PORT} (DB: ${DB_PATH})`);
    // Background subtle update check (non-blocking)
    checkRemoteUpdate(APP_VERSION).catch(() => {});
  });
}

module.exports = { server, db, OFFICIAL_NEXUS_PIX, APP_VERSION };
