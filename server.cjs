'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { buildPixBrCode } = require('./pix-emv.cjs');
const { generateQrSvg } = require('./qr-svg.cjs');
const {
  TRIAL_DAYS,
  PLANS_CATALOG,
  calculateModularEnterprisePrice,
  isChristmasSeason,
  signLicenseRecord,
  evaluateLicense,
  checkRemoteUpdate,
  getUpdateCache
} = require('./license-guard.cjs');
const os = require('node:os');

const APP_VERSION = '3.2.16';
const OWNER_FULL_MODE = process.env.UB_OWNER_FULL === '1';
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
  key: '08909025697',
  key_type: 'cpf',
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
db.exec('PRAGMA foreign_keys = ON;');

// --- Cloud Persistence Vault (Supabase São Paulo sa-east-1 — 24/7 independent of local PC) ---
const UB_SUPABASE_URL = String(process.env.UB_SUPABASE_URL || '').replace(/\/+$/, '');
const UB_SUPABASE_ANON_KEY = String(process.env.UB_SUPABASE_ANON_KEY || '');
const UB_VAULT_SECRET = String(process.env.UB_VAULT_SECRET || '');
const UB_CLOUD_VAULT_ENABLED = Boolean(UB_SUPABASE_URL && UB_SUPABASE_ANON_KEY && UB_VAULT_SECRET);
let _cloudVaultRestored = false;
let _lastVaultSyncMs = 0;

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

async function ensureCloudVaultRestored() {
  if (_cloudVaultRestored || !UB_CLOUD_VAULT_ENABLED || process.env.VERCEL !== '1') return;
  _cloudVaultRestored = true;
  try {
    const cnt = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    if (cnt > 0) return;
    const res = await callSupabaseRpc('ub_vault_load', { p_secret: UB_VAULT_SECRET, p_app_id: 'ultrabarber-prod' });
    if (res && res.ok && res.found && res.db_b64) {
      const buf = Buffer.from(res.db_b64, 'base64');
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (!res.sha256 || sha === res.sha256) {
        try { db.close(); } catch {}
        fs.writeFileSync(DB_PATH, buf);
        db = new DatabaseSync(DB_PATH);
        db.exec('PRAGMA journal_mode = WAL;');
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  } catch {}
}

async function syncVaultToSupabase() {
  if (!UB_CLOUD_VAULT_ENABLED || process.env.VERCEL !== '1') return;
  const now = Date.now();
  if (now - _lastVaultSyncMs < 1500) return;
  _lastVaultSyncMs = now;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const buf = fs.readFileSync(DB_PATH);
    if (buf.length > 4 * 1024 * 1024) return;
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    await callSupabaseRpc('ub_vault_save', {
      p_secret: UB_VAULT_SECRET,
      p_app_id: 'ultrabarber-prod',
      p_version: APP_VERSION,
      p_db_b64: buf.toString('base64'),
      p_sha256: sha
    });
  } catch {}
}
db.exec('PRAGMA busy_timeout = 5000;');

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
function ensureColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}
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
ensureColumn('sales', 'payment_link_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sales', 'last_reminder_sent_at', "TEXT NOT NULL DEFAULT ''");
db.exec(`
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
`);

// --- Helpers ---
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

function logAudit(uid, actor, action, targetType, targetId, details = '') {
  db.prepare(
    'INSERT INTO audit_log (uid, actor, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(uid, cleanStr(actor, 80), cleanStr(action, 60), cleanStr(targetType, 40), String(targetId ?? ''), cleanStr(details, 300), nowIso());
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
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (contentType) res.setHeader('Content-Type', contentType);
}

function sendJson(res, status, data, extraHeaders = {}) {
  securityHeaders(res, 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.writeHead(status);
  res.end(JSON.stringify(data));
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

function getSessionUser(req) {
  const token = parseCookies(req).ub_session;
  if (!token || token.length < 20) return null;
  const row = db
    .prepare('SELECT u.id, u.email, u.name, u.shop_name, u.plan, u.password_hash, s.expires_at, s.partner_id FROM sessions s JOIN users u ON u.id = s.uid WHERE s.token = ?')
    .get(token);
  if (!row || row.expires_at < Date.now()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  let role = 'dono';
  let permissions = { caixa: true, estoque: true, cadastros: true, config: true };
  let displayName = row.name;
  let displayEmail = row.email;
  if (row.partner_id) {
    const p = db.prepare('SELECT * FROM partners WHERE id = ? AND uid = ? AND active = 1').get(row.partner_id, row.id);
    if (!p) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    role = p.role === 'gerente' ? 'gerente' : 'socio';
    displayName = p.name;
    displayEmail = p.email;
    if (role === 'gerente') {
      try { permissions = JSON.parse(p.permissions_json || '{}'); } catch { permissions = {}; }
    }
  }
  return { id: row.id, email: displayEmail, name: displayName, shop_name: row.shop_name, plan: row.plan, password_hash: row.password_hash, role, permissions, partner_id: row.partner_id || null, token };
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
  if (!row || row.expires_at < Date.now() || !row.active || row.deleted_at) {
    if (row) db.prepare('DELETE FROM barber_sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function createOwnerSession(uid, req, partnerId = null) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, uid, expires_at, partner_id) VALUES (?, ?, ?, ?)').run(token, uid, Date.now() + SESSION_TTL_MS, partnerId);
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  return `ub_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
}

function createBarberSession(uid, barberId, req) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO barber_sessions (token, uid, barber_id, expires_at) VALUES (?, ?, ?, ?)').run(token, uid, barberId, Date.now() + SESSION_TTL_MS);
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  return `ub_barber_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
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

function hasBarberConflict(uid, barberId, startMs, endMs, excludeApptId = null) {
  const appts = db
    .prepare("SELECT id, scheduled_at, duration_min FROM appointments WHERE uid = ? AND barber_id = ? AND status IN ('agendado', 'confirmado')")
    .all(uid, barberId);
  for (const a of appts) {
    if (excludeApptId && a.id === excludeApptId) continue;
    const aStart = parseIsoMs(a.scheduled_at);
    const aEnd = aStart + a.duration_min * 60000;
    if (Number.isFinite(aStart) && startMs < aEnd && aStart < endMs) {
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

function seedStarterData(uid, ownerName, shopName) {
  const ts = nowIso();
  db.prepare(
    `INSERT OR IGNORE INTO shop_settings (uid, shop_name, pix_merchant_name, pix_city, loyalty_target, theme, open_hour, close_hour, brand_highlight_color, updated_at)
     VALUES (?, ?, ?, 'BRASIL', 10, 'barber-gold', '09:00', '20:00', '#d4a64a', ?)`
  ).run(uid, shopName, shopName.slice(0, 25), ts);

  const portalToken = crypto.randomBytes(16).toString('hex');
  db.prepare(
    `INSERT INTO barbers (uid, barber_code, name, specialty, commission_pct, pin_hash, portal_token, active, created_at)
     VALUES (?, '01', ?, 'Corte, Degradê & Barba', 50, ?, ?, 1, ?)`
  ).run(uid, ownerName, hashSecret('1234'), portalToken, ts);

  const starterServices = [
    [1, 'Corte Masculino', 3500, 30],
    [2, 'Barba Completa', 2500, 25],
    [3, 'Combo Corte + Barba', 5500, 50],
    [4, 'Sobrancelha na Navalha', 1500, 15]
  ];
  const insSvc = db.prepare(
    'INSERT INTO services (uid, code_num, name, price_cents, duration_min, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  );
  for (const [num, name, price, dur] of starterServices) insSvc.run(uid, num, name, price, dur, ts);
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
  let rel = urlPath === '/' ? '/index.html' : urlPath === '/barber' ? '/barber.html' : urlPath;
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
  if (rel === '/sw.js' || rel === '/index.html' || rel === '/barber.html' || rel === '/app.js' || rel === '/barber.js' || rel === '/style.css') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=3600');
  }
  res.writeHead(200);
  fs.createReadStream(fullPath).pipe(res);
}

function getLiveAssetsHash() {
  const files = ['index.html', 'style.css', 'app.js', 'barber.html', 'barber.js', 'sw.js'];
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
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    if (pathname === '/health' && method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, { ok: true, app: 'UltraBarber', version: APP_VERSION, assets_hash: getLiveAssetsHash(), db: UB_CLOUD_VAULT_ENABLED ? 'sqlite-wal+supabase-sa-east-1' : 'sqlite-wal', cloud_vault: UB_CLOUD_VAULT_ENABLED, pix_ready: true, owner_desktop_unlock: process.env.ULTRABARBER_OWNER_DESKTOP === '1', timestamp: nowIso() });
    }

    if (pathname === '/api/nexus/heartbeat' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        app: 'UltraBarber',
        version: APP_VERSION,
        cloud_vault: UB_CLOUD_VAULT_ENABLED,
        region: 'sa-east-1',
        reconnect_endpoints: ['https://ultrabarber-oficial.vercel.app'],
        timestamp: nowIso()
      });
    }

    if (pathname.startsWith('/api/')) {
      await ensureCloudVaultRestored();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        res.on('finish', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            syncVaultToSupabase().catch(() => {});
          }
        });
      }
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
      if (process.env.ULTRABARBER_OWNER_DESKTOP !== '1') {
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

    if (pathname === '/api/plans' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        trial_days: TRIAL_DAYS,
        plans: PLANS_CATALOG,
        support_pix: { key: OFFICIAL_NEXUS_PIX.key, key_type: OFFICIAL_NEXUS_PIX.key_type, merchant_name: OFFICIAL_NEXUS_PIX.merchant_name, merchant_city: OFFICIAL_NEXUS_PIX.merchant_city }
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
        key: OFFICIAL_NEXUS_PIX.key, key_type: OFFICIAL_NEXUS_PIX.key_type, txid
      });
    }

    // Password recovery endpoint (Rate-limited, zero account enumeration in production)
    if (pathname === '/api/auth/recover' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const identifier = cleanStr(body.identifier || '', 120).toLowerCase();
      if (!identifier || identifier.length < 4) return sendJson(res, 400, { error: 'Informe um e-mail ou telefone cadastrado.' });
      const isLocal = process.env.ULTRABARBER_OWNER_DESKTOP === '1';
      let u = null;
      if (isLocal) {
        u = db.prepare('SELECT id, email, name FROM users WHERE lower(email) = ?').get(identifier)
          || db.prepare('SELECT u.id, u.email, u.name FROM shop_settings s JOIN users u ON u.id = s.uid WHERE replace(replace(s.owner_whatsapp, "-", ""), " ", "") LIKE ?').get('%' + identifier.replace(/\D/g, '') + '%');
      }
      const code = String(Math.floor(100000 + Math.random() * 900000));
      return sendJson(res, 200, {
        ok: true,
        message: 'Se o e-mail ou telefone estiver cadastrado, você receberá as instruções de recuperação.',
        local_preview_code: isLocal && u ? code : undefined
      });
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

    // --- Owner Auth ---
    if (pathname === '/api/auth/register' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const name = cleanStr(body.name, 80);
      const shopName = cleanStr(body.shop_name || `Barbearia ${name}`, 100);
      const password = String(body.password || '');
      if (!email || !email.includes('@') || !name || password.length < 6) {
        return sendJson(res, 400, { error: 'Informe nome, e-mail válido e senha com 6+ caracteres.' });
      }
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) return sendJson(res, 409, { error: 'E-mail já cadastrado.' });
      const ts = nowIso();
      const info = db.prepare('INSERT INTO users (email, name, shop_name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(email, name, shopName, hashSecret(password), 'free', ts);
      const uid = Number(info.lastInsertRowid);
      seedStarterData(uid, name, shopName);
      return sendJson(res, 201, { ok: true, user: { id: uid, email, name, shop_name: shopName, plan: 'free' } }, { 'Set-Cookie': createOwnerSession(uid, req) });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const rawPwd = String(body.password || '');
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (user && verifySecret(rawPwd, user.password_hash)) {
        ensureLicenseRow(user.id, user.plan);
        return sendJson(res, 200, { ok: true, user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan, role: 'dono' } }, { 'Set-Cookie': createOwnerSession(user.id, req, null) });
      }
      const partner = db.prepare('SELECT * FROM partners WHERE email = ? AND active = 1').get(email);
      if (partner && verifySecret(rawPwd, partner.password_hash)) {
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
      return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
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
      return sendJson(res, 200, {
        authenticated: true,
        version: APP_VERSION,
        user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan },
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
          barber = db.prepare('SELECT * FROM barbers WHERE LOWER(email) = ? AND active = 1').get(low);
        } else if (digits.length === 11 || digits.length === 10) {
          barber = db.prepare(`
            SELECT * FROM barbers
            WHERE active = 1 AND (
              replace(replace(replace(cpf, '.', ''), '-', ''), ' ', '') = ?
              OR replace(replace(replace(replace(phone, '(', ''), ')', ''), '-', ''), ' ', '') = ?
            )
          `).get(digits, digits);
        }
        if (!barber && shopEmail) {
          const owner = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(shopEmail);
          if (owner) barber = db.prepare('SELECT * FROM barbers WHERE uid = ? AND LOWER(barber_code) = LOWER(?) AND active = 1').get(owner.id, identifier);
        } else if (!barber) {
          const tenantCount = db.prepare('SELECT COUNT(DISTINCT uid) AS c FROM barbers WHERE active = 1').get().c;
          if (tenantCount === 1) {
            barber = db.prepare('SELECT * FROM barbers WHERE LOWER(barber_code) = LOWER(?) AND active = 1').get(identifier);
          } else {
            return sendJson(res, 400, { error: 'Informe seu E-mail, CPF ou Telefone cadastrado (ou escaneie o QR Code da barbearia).' });
          }
        }
      }
      if (!barber) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
      if (!barber.active || barber.deleted_at) {
        return sendJson(res, 403, { error: 'Acesso desativado pela barbearia. Seu histórico de comissões permanece salvo e disponível para impressão.' });
      }
      if (!barber.pin_hash || !verifySecret(pin, barber.pin_hash)) {
        return sendJson(res, 401, { error: 'Senha do barbeiro incorreta.' });
      }
      return sendJson(
        res,
        200,
        { ok: true, barber: { id: barber.id, name: barber.name, barber_code: barber.barber_code, commission_pct: barber.commission_pct } },
        { 'Set-Cookie': createBarberSession(barber.uid, barber.id, req) }
      );
    }

    // --- Barber Password Recovery by Email + Automatic Security Alert to Owner Central (v3.2.1) ---
    if (pathname === '/api/barber/recover/request' && method === 'POST') {
      if (!checkAuthRateLimit(getClientIp(req))) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email || '', 120).toLowerCase();
      if (!email || !email.includes('@')) return sendJson(res, 400, { error: 'Informe o e-mail cadastrado pelo dono da barbearia.' });
      const isLocal = process.env.ULTRABARBER_OWNER_DESKTOP === '1';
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
      const today = nowIso().slice(0, 10);
      const balances = getBarberBalances(bs.uid, bs.barber_id);
      const salesToday = db
        .prepare("SELECT * FROM sales WHERE uid = ? AND barber_id = ? AND substr(created_at,1,10) = ? ORDER BY id DESC")
        .all(bs.uid, bs.barber_id, today);
      const allSales = db
        .prepare('SELECT * FROM sales WHERE uid = ? AND barber_id = ? ORDER BY id DESC LIMIT 100')
        .all(bs.uid, bs.barber_id);
      const payouts = db
        .prepare('SELECT * FROM commission_payouts WHERE uid = ? AND barber_id = ? ORDER BY id DESC LIMIT 50')
        .all(bs.uid, bs.barber_id);
      const activeTickets = db
        .prepare("SELECT * FROM commission_payout_tickets WHERE uid = ? AND barber_id = ? AND status = 'pendente' AND expires_at > ? ORDER BY id DESC")
        .all(bs.uid, bs.barber_id, Date.now());

      return sendJson(res, 200, {
        ok: true,
        authenticated: true,
        barber: { id: bs.barber_id, name: bs.name, barber_code: bs.barber_code, commission_pct: bs.commission_pct },
        shop: { name: bs.shop_name, logo_data_url: bs.logo_data_url, theme: bs.theme },
        balances,
        sales_today: salesToday,
        sales_history: allSales,
        payouts,
        active_tickets: activeTickets
      });
    }

    if (pathname === '/api/barber/payout-ticket' && method === 'POST') {
      const bs = getBarberSession(req);
      if (!bs) return sendJson(res, 401, { error: 'BARBER_AUTH_REQUIRED' });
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
      if (!user) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const uid = user.id;

      // Server-side RBAC enforcement for limited Managers (gerente)
      if (user.role === 'gerente') {
        const p = user.permissions || {};
        if ((pathname.startsWith('/api/cash') || pathname.startsWith('/api/commissions')) && !p.caixa) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Acesso ao Caixa/Comissões não liberado para este gerente.' });
        }
        if (pathname.startsWith('/api/inventory') && !p.estoque) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Acesso ao Estoque não liberado para este gerente.' });
        }
        if ((pathname.startsWith('/api/barbers') || pathname.startsWith('/api/services')) && method !== 'GET' && !p.cadastros) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Cadastro de Barbeiros/Serviços não liberado para este gerente.' });
        }
        if ((pathname.startsWith('/api/settings') || pathname === '/api/export/json') && !p.config) {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Configurações/Planos não liberados para este gerente.' });
        }
        if (pathname.startsWith('/api/partners') || pathname === '/api/auth/account') {
          return sendJson(res, 403, { error: 'FORBIDDEN_ROLE_PERMISSION: Apenas o Dono ou Sócio Pleno pode gerenciar acessos ou excluir a conta.' });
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
        let logoData = cur ? cur.logo_data_url : '';
        if (typeof body.logo_data_url === 'string') {
          if (body.logo_data_url === '' || /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.logo_data_url)) {
            if (body.logo_data_url.length <= 260000) logoData = body.logo_data_url;
          }
        }
        const ts = nowIso();
        db.prepare(
          `UPDATE shop_settings SET shop_name=?, phone=?, address=?, pix_key=?, pix_merchant_name=?, pix_city=?, loyalty_target=?, theme=?, logo_data_url=?, brand_highlight_color=?, owner_whatsapp=?, whatsapp_webhook_url=?, updated_at=? WHERE uid=?`
        ).run(shopName, phone, address, pixKey, pixMerchant, pixCity, loyaltyTarget, theme, logoData, brandColor, ownerWa, waWebhook, ts, uid);
        db.prepare('UPDATE users SET shop_name = ? WHERE id = ?').run(shopName, uid);
        const updated = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        return sendJson(res, 200, { ok: true, settings: { ...updated, has_custom_admin_pin: Boolean(updated.admin_pin_hash), admin_pin_hash: undefined } });
      }

      if (pathname === '/api/settings/admin-pin' && method === 'PUT') {
        const body = await readJsonBody(req);
        if (!verifyAdminPin(user, body.current_pin)) {
          return sendJson(res, 403, { error: 'Senha atual incorreta (use sua senha de login ou PIN mestre atual).' });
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
          const payNotes = cleanStr(body.payment_notes, 120);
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
        const payNotes = cleanStr(body.payment_notes, 120);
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
        const rows = db.prepare('SELECT * FROM services WHERE uid = ? ORDER BY code_num ASC, id ASC').all(uid);
        return sendJson(res, 200, { ok: true, services: rows });
      }
      if (pathname === '/api/services' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        const priceCents = toInt(body.price_cents, -1);
        const durationMin = Math.max(5, Math.min(300, toInt(body.duration_min, 30)));
        if (!name || priceCents < 0) return sendJson(res, 400, { error: 'Nome e preço obrigatórios.' });
        const maxCode = db.prepare('SELECT COALESCE(MAX(code_num), 0) AS m FROM services WHERE uid = ?').get(uid).m;
        const codeNum = toInt(body.code_num, maxCode + 1);
        const info = db.prepare('INSERT INTO services (uid, code_num, name, price_cents, duration_min, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
          .run(uid, codeNum, name, priceCents, durationMin, nowIso());
        return sendJson(res, 201, { ok: true, service: db.prepare('SELECT * FROM services WHERE id = ?').get(Number(info.lastInsertRowid)) });
      }
      const svcMatch = pathname.match(/^\/api\/services\/(\d+)$/);
      if (svcMatch && method === 'DELETE') {
        db.prepare('DELETE FROM services WHERE id = ? AND uid = ?').run(Number(svcMatch[1]), uid);
        return sendJson(res, 200, { ok: true });
      }

      // --- CLIENTS (with created_at, cut history, pending payments & Free limit) ---
      if (pathname === '/api/clients' && method === 'GET') {
        const q = cleanStr(parsedUrl.searchParams.get('q') || '', 80);
        const rows = q
          ? db.prepare('SELECT * FROM clients WHERE uid = ? AND (name LIKE ? OR phone LIKE ?) ORDER BY id DESC').all(uid, `%${q}%`, `%${q}%`)
          : db.prepare('SELECT * FROM clients WHERE uid = ? ORDER BY id DESC').all(uid);
        const pendStmt = db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS c FROM sales WHERE uid = ? AND client_id = ? AND payment_status = 'pendente'");
        return sendJson(res, 200, { ok: true, clients: rows.map((c) => ({ ...c, pending_cents: pendStmt.get(uid, c.id).c })) });
      }
      if (pathname === '/api/clients' && method === 'POST') {
        const cliCount = db.prepare('SELECT COUNT(*) AS c FROM clients WHERE uid = ?').get(uid).c;
        if (cliCount >= license.limits.max_clients) {
          return sendJson(res, 403, { error: `Limite de ${license.limits.max_clients} clientes do plano Free atingido. Faça upgrade para clientes ilimitados.` });
        }
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Nome do cliente é obrigatório.' });
        const info = db.prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)')
          .run(uid, name, cleanStr(body.phone, 30), cleanStr(body.notes, 240), nowIso());
        return sendJson(res, 201, { ok: true, client: db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(info.lastInsertRowid)) });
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

      // --- APPOINTMENTS (supports registered OR walk-in/avulso client!) ---
      if (pathname === '/api/appointments' && method === 'GET') {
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
        sql += ' ORDER BY a.scheduled_at ASC';
        const rows = db.prepare(sql).all(...params);
        const settings = db.prepare('SELECT shop_name, owner_whatsapp FROM shop_settings WHERE uid = ?').get(uid);
        const shopLabel = (settings && settings.shop_name) || user.shop_name;
        const enriched = rows.map((r) => {
          const dtHuman = r.scheduled_at.replace('T', ' às ');
          const msg = `Olá ${r.client_name}! Confirmando seu horário de ${r.service_name} com ${r.barber_name} na ${shopLabel} em ${dtHuman}. Te esperamos!`;
          return {
            ...r,
            client_phone: r.resolved_phone,
            whatsapp_url: formatWaLink(r.resolved_phone, msg),
            owner_alert_url: settings && settings.owner_whatsapp
              ? formatWaLink(settings.owner_whatsapp, `[UltraBarber] Próximo corte: ${r.client_name} (${r.service_name}) com ${r.barber_name} em ${dtHuman}.`)
              : ''
          };
        });
        return sendJson(res, 200, { ok: true, appointments: enriched });
      }

      if (pathname === '/api/appointments' && method === 'POST') {
        const body = await readJsonBody(req);
        const barberId = toInt(body.barber_id, 0);
        const serviceId = toInt(body.service_id, 0);
        const scheduledAt = cleanStr(body.scheduled_at, 25);
        const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ? AND active = 1').get(barberId, uid);
        const service = db.prepare('SELECT * FROM services WHERE id = ? AND uid = ?').get(serviceId, uid);
        if (!barber || !service) return sendJson(res, 404, { error: 'Barbeiro ativo ou serviço não encontrado.' });

        let clientId = null;
        let clientLabel = cleanStr(body.client_label || 'Cliente 01', 80);
        let clientPhone = cleanStr(body.client_phone, 30);
        if (body.client_id) {
          const cli = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(toInt(body.client_id), uid);
          if (cli) { clientId = cli.id; clientLabel = cli.name; clientPhone = cli.phone; }
        }
        const startMs = parseIsoMs(scheduledAt);
        if (!Number.isFinite(startMs)) return sendJson(res, 400, { error: 'Data/hora inválida.' });
        const durationMin = Math.max(5, toInt(body.duration_min, service.duration_min));
        const priceCents = body.price_cents !== undefined ? Math.max(0, toInt(body.price_cents, service.price_cents)) : service.price_cents;
        const conflict = hasBarberConflict(uid, barberId, startMs, startMs + durationMin * 60000);
        if (conflict.conflict) {
          return sendJson(res, 409, {
            error: conflict.type === 'block' ? `Horário bloqueado para ${barber.name}: ${conflict.reason}.` : `Conflito de horário: ${barber.name} já tem atendimento nesse intervalo.`,
            conflict
          });
        }
        const info = db
          .prepare(
            `INSERT INTO appointments (uid, barber_id, client_id, client_label, client_phone, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?)`
          )
          .run(uid, barberId, clientId, clientLabel, clientPhone, serviceId, scheduledAt, durationMin, priceCents, barber.commission_pct, cleanStr(body.notes, 200), nowIso());
        dispatchOptionalWhatsappWebhook(uid, 'appointment_created', { barber: barber.name, client: clientLabel, service: service.name, scheduled_at: scheduledAt });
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

          db.prepare("UPDATE appointments SET status = 'concluido', commission_cents = ?, completed_at = ? WHERE id = ? AND uid = ?")
            .run(commissionCents, ts, apptId, uid);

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
        const r = db.prepare("UPDATE appointments SET status = 'concluido' WHERE id = ? AND uid = ?").run(aid, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
        return sendJson(res, 200, { ok: true, id: aid, status: 'concluido' });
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
          user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan },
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

      // --- LGPD & Google Play Mandatory In-App Account Deletion ---
      if (pathname === '/api/auth/account' && method === 'DELETE') {
        if (user.role !== 'dono') return sendJson(res, 403, { error: 'Apenas o proprietário principal pode excluir a conta.' });
        const body = await readJsonBody(req);
        if (process.env.ULTRABARBER_OWNER_DESKTOP !== '1') {
          if (!verifySecret(String(body.password || ''), user.password_hash)) {
            return sendJson(res, 401, { error: 'Senha atual incorreta. Confirme sua senha para excluir a conta.' });
          }
        }
        db.prepare('DELETE FROM sessions WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM barber_sessions WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM audit_log WHERE uid = ?').run(uid);
        db.prepare('DELETE FROM users WHERE id = ?').run(uid);
        return sendJson(res, 200, { ok: true, deleted: true }, { 'Set-Cookie': 'ub_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }

      // --- Partners / Managers (Sócios & Gerentes com senha própria, RBAC e revogação imediata) ---
      if (pathname === '/api/partners' && method === 'GET') {
        const rows = db.prepare('SELECT id, name, email, phone, role, permissions_json, active, created_at FROM partners WHERE uid = ? AND active = 1 ORDER BY id DESC').all(uid);
        return sendJson(res, 200, {
          partners: rows.map((r) => {
            let permissions = {};
            try { permissions = JSON.parse(r.permissions_json || '{}'); } catch {}
            return { ...r, permissions };
          })
        });
      }

      if (pathname === '/api/partners' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        const email = cleanStr(body.email, 120).toLowerCase();
        const phone = cleanStr(body.phone || '', 30);
        const role = body.role === 'gerente' ? 'gerente' : 'socio';
        const password = String(body.password || '');
        if (!name || !email || !email.includes('@') || password.length < 6) {
          return sendJson(res, 400, { error: 'Informe nome, e-mail válido e senha com 6+ caracteres para o sócio/gerente.' });
        }
        const existsU = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        const existsActiveP = db.prepare('SELECT id FROM partners WHERE email = ? AND active = 1').get(email);
        if (existsU || existsActiveP) return sendJson(res, 409, { error: 'Este e-mail já possui acesso cadastrado.' });
        const perms = role === 'socio'
          ? { caixa: true, estoque: true, cadastros: true, config: true }
          : {
              caixa: Boolean(body.permissions?.caixa),
              estoque: Boolean(body.permissions?.estoque),
              cadastros: Boolean(body.permissions?.cadastros),
              config: Boolean(body.permissions?.config)
            };
        const ts = nowIso();
        const revokedSame = db.prepare('SELECT id FROM partners WHERE email = ? AND uid = ? AND active = 0').get(email, uid);
        let pid;
        if (revokedSame) {
          db.prepare('UPDATE partners SET name = ?, phone = ?, role = ?, permissions_json = ?, password_hash = ?, active = 1, created_at = ? WHERE id = ?')
            .run(name, phone, role, JSON.stringify(perms), hashSecret(password), ts, revokedSame.id);
          pid = revokedSame.id;
        } else {
          const info = db.prepare('INSERT INTO partners (uid, name, email, phone, role, permissions_json, password_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)')
            .run(uid, name, email, phone, role, JSON.stringify(perms), hashSecret(password), ts);
          pid = Number(info.lastInsertRowid);
        }
        return sendJson(res, 201, { ok: true, id: pid, name, email, phone, role, permissions: perms });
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
    return sendJson(res, status, { error: err.message || 'INTERNAL_SERVER_ERROR' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`UltraBarber v${APP_VERSION} online em http://${HOST}:${PORT} (DB: ${DB_PATH})`);
    // Background subtle update check (non-blocking)
    checkRemoteUpdate(APP_VERSION).catch(() => {});
  });
}

module.exports = { server, db, OFFICIAL_NEXUS_PIX, APP_VERSION };
