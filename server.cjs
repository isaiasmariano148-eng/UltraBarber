'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { buildPixBrCode } = require('./pix-emv.cjs');

const APP_VERSION = '1.0.0';
const PORT = Number(process.env.PORT || 18790);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = process.env.UB_DB_PATH || path.join(__dirname, 'ultrabarber.sqlite');
const MAX_BODY_BYTES = 256 * 1024;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const OFFICIAL_NEXUS_PIX = Object.freeze({
  key: '08909025697',
  key_type: 'cpf',
  merchant_name: 'ISAIAS MARIANO',
  merchant_city: 'BRASIL',
  txid_prefix: 'NEXUSUB'
});

const PLANS = Object.freeze([
  {
    id: 'free',
    name: 'Free Autônomo',
    price_cents: 0,
    period: 'permanente',
    max_barbers: 1,
    badge: 'Gratuito para sempre',
    features: [
      '1 barbeiro com agenda anti-conflito',
      'Clientes ilimitados + cartão fidelidade',
      'Caixa diário + cobrança Pix Copia e Cola',
      'Lembrete WhatsApp em 1 clique',
      'Funciona offline como app (PWA)'
    ]
  },
  {
    id: 'pro',
    name: 'Pro Barbearia',
    price_cents: 2990,
    period: 'mensal',
    max_barbers: 5,
    badge: 'Mais popular',
    features: [
      'Até 5 barbeiros com comissões automáticas',
      'Bloqueio de horários, almoço e folgas',
      'Controle de estoque com alerta de mínimo',
      'Relatório de caixa e exportação LGPD JSON',
      'Downgrade automático para Free sem perda de dados'
    ]
  },
  {
    id: 'equipe',
    name: 'Equipe Master',
    price_cents: 5990,
    period: 'mensal',
    max_barbers: 999,
    badge: 'Barbearias em escala',
    features: [
      'Barbeiros ilimitados + multi-serviços',
      'Comissionamento individual por profissional',
      'Gestão completa de estoque e insumos',
      'Prioridade em novos recursos do ecossistema Nexus',
      'Sem fidelidade — cancele quando quiser'
    ]
  }
]);

// --- Database Setup ---
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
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
  updated_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS barbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  name TEXT NOT NULL,
  specialty TEXT NOT NULL DEFAULT 'Corte e Barba',
  phone TEXT NOT NULL DEFAULT '',
  commission_pct INTEGER NOT NULL DEFAULT 50,
  active INTEGER NOT NULL DEFAULT 1,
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
  client_id INTEGER NOT NULL,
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
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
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
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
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

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER,
  rating INTEGER NOT NULL,
  positives TEXT NOT NULL DEFAULT '',
  negatives TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_appointments_uid_sched ON appointments(uid, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_appointments_barber ON appointments(uid, barber_id, status);
CREATE INDEX IF NOT EXISTS idx_cash_uid_date ON cash_entries(uid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_clients_uid ON clients(uid);
CREATE INDEX IF NOT EXISTS idx_inventory_uid ON inventory(uid);
`);

// --- Helpers ---
function nowIso() {
  return new Date().toISOString();
}

function cleanStr(val, max = 160) {
  return String(val ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);
}

function toInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// Simple sliding window rate limiter for auth endpoints
const authHits = new Map();
function checkAuthRateLimit(ip) {
  if (process.env.UB_DISABLE_RATE_LIMIT === '1') return true;
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const arr = (authHits.get(ip) || []).filter((t) => now - t < windowMs);
  if (arr.length >= 25) return false;
  arr.push(now);
  authHits.set(ip, arr);
  return true;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function securityHeaders(res, contentType) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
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
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('INVALID_JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin navigation or CLI/API client without browser Origin header
  const host = req.headers.host;
  if (!host) return false;
  try {
    const u = new URL(origin);
    return u.host === host;
  } catch {
    return false;
  }
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.ub_session;
  if (!token || token.length < 20) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.shop_name, u.plan, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.uid
       WHERE s.token = ?`
    )
    .get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, shop_name: row.shop_name, plan: row.plan, token };
}

function createSession(uid, req) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions (token, uid, expires_at) VALUES (?, ?, ?)').run(token, uid, expiresAt);
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  const cookie = `ub_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
  return { token, cookie };
}

function parseIsoMs(iso) {
  const ms = Date.parse(String(iso || ''));
  return Number.isFinite(ms) ? ms : NaN;
}

function hasBarberConflict(uid, barberId, startMs, endMs, excludeApptId = null) {
  // Check active appointments for this barber
  const appts = db
    .prepare(
      `SELECT id, scheduled_at, duration_min FROM appointments
       WHERE uid = ? AND barber_id = ? AND status IN ('agendado', 'confirmado')`
    )
    .all(uid, barberId);
  for (const a of appts) {
    if (excludeApptId && a.id === excludeApptId) continue;
    const aStart = parseIsoMs(a.scheduled_at);
    const aEnd = aStart + a.duration_min * 60000;
    if (Number.isFinite(aStart) && startMs < aEnd && aStart < endMs) {
      return { conflict: true, type: 'appointment', id: a.id, at: a.scheduled_at };
    }
  }
  // Check barber blocks (folgas / almoço)
  const blocks = db
    .prepare('SELECT id, start_at, end_at, reason FROM barber_blocks WHERE uid = ? AND barber_id = ?')
    .all(uid, barberId);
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
    `INSERT OR IGNORE INTO shop_settings (uid, shop_name, pix_merchant_name, pix_city, loyalty_target, theme, open_hour, close_hour, updated_at)
     VALUES (?, ?, ?, 'BRASIL', 10, 'barber-gold', '09:00', '20:00', ?)`
  ).run(uid, shopName, shopName.slice(0, 25), ts);

  db.prepare(
    `INSERT INTO barbers (uid, name, specialty, commission_pct, active, created_at)
     VALUES (?, ?, 'Corte, Degradê & Barba', 50, 1, ?)`
  ).run(uid, ownerName, ts);

  const starterServices = [
    ['Corte Masculino', 3500, 30],
    ['Barba Completa', 2500, 25],
    ['Combo Corte + Barba', 5500, 50],
    ['Sobrancelha na Navalha', 1500, 15]
  ];
  const insSvc = db.prepare(
    'INSERT INTO services (uid, name, price_cents, duration_min, active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
  );
  for (const [name, price, dur] of starterServices) {
    insSvc.run(uid, name, price, dur, ts);
  }
}

function formatWaLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const br = digits.length <= 11 ? `55${digits}` : digits;
  return `https://wa.me/${br}?text=${encodeURIComponent(text)}`;
}

// --- Static File Server ---
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  if (rel === '/.well-known/assetlinks.json') {
    securityHeaders(res, 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.writeHead(200);
    return res.end(
      JSON.stringify([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'br.com.nexus.ultrabarber.twa',
            sha256_cert_fingerprints: ['CONFIGURE_YOUR_PLAY_APP_SIGNING_SHA256_FINGERPRINT']
          }
        }
      ])
    );
  }
  const safePath = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return sendJson(res, 404, { error: 'NOT_FOUND' });
  }
  const ext = path.extname(fullPath).toLowerCase();
  securityHeaders(res, MIME[ext] || 'application/octet-stream');
  if (rel === '/sw.js' || rel === '/index.html') {
    res.setHeader('Cache-Control', 'no-store');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=3600');
  }
  res.writeHead(200);
  fs.createReadStream(fullPath).pipe(res);
}

// --- HTTP Router ---
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    // Health
    if (pathname === '/health' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        app: 'UltraBarber',
        version: APP_VERSION,
        db: 'sqlite-wal',
        pix_ready: true,
        timestamp: nowIso()
      });
    }

    // Public Plans
    if (pathname === '/api/plans' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        plans: PLANS,
        support_pix: {
          key: OFFICIAL_NEXUS_PIX.key,
          key_type: OFFICIAL_NEXUS_PIX.key_type,
          merchant_name: OFFICIAL_NEXUS_PIX.merchant_name,
          merchant_city: OFFICIAL_NEXUS_PIX.merchant_city
        }
      });
    }

    // CSRF protection for mutating API routes
    if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      if (!isSameOrigin(req)) {
        return sendJson(res, 403, { error: 'CSRF_ORIGIN_MISMATCH' });
      }
    }

    // --- Auth Routes ---
    if (pathname === '/api/auth/register' && method === 'POST') {
      const ip = req.socket.remoteAddress || 'local';
      if (!checkAuthRateLimit(ip)) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const name = cleanStr(body.name, 80);
      const shopName = cleanStr(body.shop_name || `Barbearia ${name}`, 100);
      const password = String(body.password || '');
      if (!email || !email.includes('@') || !name || password.length < 6) {
        return sendJson(res, 400, { error: 'Dados inválidos. Informe nome, e-mail válido e senha com 6+ caracteres.' });
      }
      const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (exists) return sendJson(res, 409, { error: 'E-mail já cadastrado.' });
      const pwHash = hashPassword(password);
      const ts = nowIso();
      const info = db
        .prepare('INSERT INTO users (email, name, shop_name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(email, name, shopName, pwHash, 'free', ts);
      const uid = Number(info.lastInsertRowid);
      seedStarterData(uid, name, shopName);
      const sess = createSession(uid, req);
      return sendJson(
        res,
        201,
        { ok: true, user: { id: uid, email, name, shop_name: shopName, plan: 'free' } },
        { 'Set-Cookie': sess.cookie }
      );
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const ip = req.socket.remoteAddress || 'local';
      if (!checkAuthRateLimit(ip)) return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      const body = await readJsonBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const password = String(body.password || '');
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: 'E-mail ou senha incorretos.' });
      }
      const sess = createSession(user.id, req);
      return sendJson(
        res,
        200,
        { ok: true, user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan } },
        { 'Set-Cookie': sess.cookie }
      );
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const cookies = parseCookies(req);
      if (cookies.ub_session) {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(cookies.ub_session);
      }
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': 'ub_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }
      );
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getSessionUser(req);
      if (!user) return sendJson(res, 200, { authenticated: false, user: null });
      const settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(user.id);
      return sendJson(res, 200, {
        authenticated: true,
        user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan },
        settings
      });
    }

    // Public Support Pix (works even before login so anyone can support the project!)
    if (pathname === '/api/pix/support' && method === 'POST') {
      const body = await readJsonBody(req);
      const amountCents = toInt(body.amount_cents, 0);
      if (amountCents < 0 || amountCents > 10000000) {
        return sendJson(res, 400, { error: 'Valor inválido.' });
      }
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
        ok: true,
        br_code: brCode,
        amount_cents: amountCents,
        recipient: OFFICIAL_NEXUS_PIX.merchant_name,
        key: OFFICIAL_NEXUS_PIX.key,
        key_type: OFFICIAL_NEXUS_PIX.key_type,
        txid
      });
    }

    // Public or authenticated Feedback
    if (pathname === '/api/feedback' && method === 'POST') {
      const user = getSessionUser(req);
      const body = await readJsonBody(req);
      const rating = toInt(body.rating, 0);
      if (rating < 1 || rating > 5) return sendJson(res, 400, { error: 'Nota deve ser entre 1 e 5.' });
      const positives = cleanStr(body.positives, 600);
      const negatives = cleanStr(body.negatives, 600);
      const ts = nowIso();
      const info = db
        .prepare('INSERT INTO feedback (uid, rating, positives, negatives, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(user ? user.id : null, rating, positives, negatives, ts);
      return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid), rating, created_at: ts });
    }

    // --- Authenticated API Routes ---
    if (pathname.startsWith('/api/')) {
      const user = getSessionUser(req);
      if (!user) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const uid = user.id;

      // Dashboard Summary
      if (pathname === '/api/dashboard' && method === 'GET') {
        const today = nowIso().slice(0, 10);
        const monthPrefix = today.slice(0, 7);
        const apptsToday = db
          .prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status != 'cancelado'")
          .get(uid, today).c;
        const apptsCompletedToday = db
          .prepare("SELECT COUNT(*) AS c FROM appointments WHERE uid = ? AND substr(scheduled_at,1,10) = ? AND status = 'concluido'")
          .get(uid, today).c;
        const cashToday = db
          .prepare(
            `SELECT
               COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
               COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
               COALESCE(SUM(commission_cents), 0) AS comm_cents
             FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,10) = ?`
          )
          .get(uid, today);
        const cashMonth = db
          .prepare(
            `SELECT
               COALESCE(SUM(CASE WHEN type='entrada' THEN amount_cents ELSE 0 END), 0) AS in_cents,
               COALESCE(SUM(CASE WHEN type='saida' THEN amount_cents ELSE 0 END), 0) AS out_cents,
               COALESCE(SUM(commission_cents), 0) AS comm_cents
             FROM cash_entries WHERE uid = ? AND substr(occurred_at,1,7) = ?`
          )
          .get(uid, monthPrefix);
        const totalClients = db.prepare('SELECT COUNT(*) AS c FROM clients WHERE uid = ?').get(uid).c;
        const lowStockCount = db.prepare('SELECT COUNT(*) AS c FROM inventory WHERE uid = ? AND qty <= min_qty').get(uid).c;
        const commissionsByBarber = db
          .prepare(
            `SELECT b.id, b.name, b.commission_pct,
               COUNT(c.id) AS services_count,
               COALESCE(SUM(c.amount_cents), 0) AS gross_cents,
               COALESCE(SUM(c.commission_cents), 0) AS commission_cents
             FROM barbers b
             LEFT JOIN cash_entries c ON c.barber_id = b.id AND c.uid = b.uid AND c.type = 'entrada' AND substr(c.occurred_at,1,7) = ?
             WHERE b.uid = ?
             GROUP BY b.id ORDER BY commission_cents DESC`
          )
          .all(monthPrefix, uid);

        return sendJson(res, 200, {
          ok: true,
          today,
          appointments_today: apptsToday,
          appointments_completed_today: apptsCompletedToday,
          cash_today: {
            in_cents: cashToday.in_cents,
            out_cents: cashToday.out_cents,
            commission_cents: cashToday.comm_cents,
            net_cents: cashToday.in_cents - cashToday.out_cents - cashToday.comm_cents
          },
          cash_month: {
            in_cents: cashMonth.in_cents,
            out_cents: cashMonth.out_cents,
            commission_cents: cashMonth.comm_cents,
            net_cents: cashMonth.in_cents - cashMonth.out_cents - cashMonth.comm_cents
          },
          total_clients: totalClients,
          low_stock_count: lowStockCount,
          commissions_by_barber: commissionsByBarber
        });
      }

      // Demo Seed (populates sample clients, appointment, and stock for 1-click evaluation)
      if (pathname === '/api/demo/seed' && method === 'POST') {
        const ts = nowIso();
        const barber = db.prepare('SELECT id FROM barbers WHERE uid = ? ORDER BY id ASC LIMIT 1').get(uid);
        const service = db.prepare('SELECT id, price_cents, duration_min FROM services WHERE uid = ? ORDER BY id ASC LIMIT 1').get(uid);
        if (!barber || !service) return sendJson(res, 400, { error: 'Cadastre ao menos 1 barbeiro e 1 serviço.' });

        const c1 = db
          .prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Carlos Eduardo', '11998765432', 'Degradê navalhado + barba baixa', 9, 9, ts);
        const c2 = db
          .prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uid, 'Rafael Souza', '11991234567', 'Social na tesoura', 4, 4, ts);

        const today = ts.slice(0, 10);
        const sched = `${today}T14:00`;
        const conflict = hasBarberConflict(uid, barber.id, parseIsoMs(sched), parseIsoMs(sched) + service.duration_min * 60000);
        if (!conflict.conflict) {
          db.prepare(
            `INSERT INTO appointments (uid, barber_id, client_id, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 50, 'agendado', 'Cliente fidelidade (9/10)', ?)`
          ).run(uid, barber.id, Number(c1.lastInsertRowid), service.id, sched, service.duration_min, service.price_cents, ts);
        }
        db.prepare(
          'INSERT INTO inventory (uid, name, sku, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(uid, 'Pomada Modeladora Matte 150g', 'POM-150', 2, 5, 1800, 4500, ts, ts);
        db.prepare(
          'INSERT INTO inventory (uid, name, sku, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(uid, 'Lâmina Barbear Caixa c/ 50', 'LAM-50', 12, 4, 2200, 0, ts, ts);

        return sendJson(res, 200, { ok: true, clients_added: 2, stock_added: 2 });
      }

      // Settings
      if (pathname === '/api/settings' && method === 'GET') {
        const s = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        return sendJson(res, 200, { ok: true, settings: s });
      }
      if (pathname === '/api/settings' && method === 'PUT') {
        const body = await readJsonBody(req);
        const shopName = cleanStr(body.shop_name || user.shop_name, 100);
        const phone = cleanStr(body.phone, 30);
        const address = cleanStr(body.address, 180);
        const pixKey = cleanStr(body.pix_key, 100);
        const pixMerchant = cleanStr(body.pix_merchant_name || shopName, 25);
        const pixCity = cleanStr(body.pix_city || 'BRASIL', 15);
        const loyaltyTarget = Math.max(1, Math.min(50, toInt(body.loyalty_target, 10)));
        const theme = ['barber-gold', 'daylight'].includes(body.theme) ? body.theme : 'barber-gold';
        const openHour = cleanStr(body.open_hour || '09:00', 5);
        const closeHour = cleanStr(body.close_hour || '20:00', 5);
        const ts = nowIso();
        db.prepare(
          `UPDATE shop_settings SET shop_name=?, phone=?, address=?, pix_key=?, pix_merchant_name=?, pix_city=?, loyalty_target=?, theme=?, open_hour=?, close_hour=?, updated_at=? WHERE uid=?`
        ).run(shopName, phone, address, pixKey, pixMerchant, pixCity, loyaltyTarget, theme, openHour, closeHour, ts, uid);
        db.prepare('UPDATE users SET shop_name = ? WHERE id = ?').run(shopName, uid);
        const updated = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        return sendJson(res, 200, { ok: true, settings: updated });
      }

      // Barbers CRUD
      if (pathname === '/api/barbers' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM barbers WHERE uid = ? ORDER BY active DESC, id ASC').all(uid);
        return sendJson(res, 200, { ok: true, barbers: rows });
      }
      if (pathname === '/api/barbers' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Nome do barbeiro é obrigatório.' });
        const specialty = cleanStr(body.specialty || 'Corte e Barba', 100);
        const phone = cleanStr(body.phone, 30);
        const comm = Math.max(0, Math.min(100, toInt(body.commission_pct, 50)));
        const ts = nowIso();
        const info = db
          .prepare('INSERT INTO barbers (uid, name, specialty, phone, commission_pct, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
          .run(uid, name, specialty, phone, comm, ts);
        return sendJson(res, 201, {
          ok: true,
          barber: db.prepare('SELECT * FROM barbers WHERE id = ?').get(Number(info.lastInsertRowid))
        });
      }
      const barberMatch = pathname.match(/^\/api\/barbers\/(\d+)$/);
      if (barberMatch && method === 'DELETE') {
        const id = Number(barberMatch[1]);
        const r = db.prepare('DELETE FROM barbers WHERE id = ? AND uid = ?').run(id, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        return sendJson(res, 200, { ok: true });
      }

      // Barber Blocks (Folgas / Bloqueios de horário)
      if (pathname === '/api/blocks' && method === 'GET') {
        const rows = db
          .prepare(
            `SELECT bl.*, b.name AS barber_name
             FROM barber_blocks bl JOIN barbers b ON b.id = bl.barber_id
             WHERE bl.uid = ? ORDER BY bl.start_at ASC`
          )
          .all(uid);
        return sendJson(res, 200, { ok: true, blocks: rows });
      }
      if (pathname === '/api/blocks' && method === 'POST') {
        const body = await readJsonBody(req);
        const barberId = toInt(body.barber_id, 0);
        const startAt = cleanStr(body.start_at, 30);
        const endAt = cleanStr(body.end_at, 30);
        const reason = cleanStr(body.reason || 'Folga / Intervalo', 120);
        const barber = db.prepare('SELECT id FROM barbers WHERE id = ? AND uid = ?').get(barberId, uid);
        if (!barber) return sendJson(res, 404, { error: 'Barbeiro não encontrado.' });
        const sMs = parseIsoMs(startAt);
        const eMs = parseIsoMs(endAt);
        if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) {
          return sendJson(res, 400, { error: 'Intervalo de bloqueio inválido.' });
        }
        const info = db
          .prepare('INSERT INTO barber_blocks (uid, barber_id, start_at, end_at, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(uid, barberId, startAt, endAt, reason, nowIso());
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }
      const blockMatch = pathname.match(/^\/api\/blocks\/(\d+)$/);
      if (blockMatch && method === 'DELETE') {
        const id = Number(blockMatch[1]);
        db.prepare('DELETE FROM barber_blocks WHERE id = ? AND uid = ?').run(id, uid);
        return sendJson(res, 200, { ok: true });
      }

      // Services CRUD
      if (pathname === '/api/services' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM services WHERE uid = ? ORDER BY active DESC, id ASC').all(uid);
        return sendJson(res, 200, { ok: true, services: rows });
      }
      if (pathname === '/api/services' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        const priceCents = toInt(body.price_cents, -1);
        const durationMin = Math.max(5, Math.min(300, toInt(body.duration_min, 30)));
        if (!name || priceCents < 0) return sendJson(res, 400, { error: 'Nome e preço (em centavos >= 0) obrigatórios.' });
        const info = db
          .prepare('INSERT INTO services (uid, name, price_cents, duration_min, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
          .run(uid, name, priceCents, durationMin, nowIso());
        return sendJson(res, 201, {
          ok: true,
          service: db.prepare('SELECT * FROM services WHERE id = ?').get(Number(info.lastInsertRowid))
        });
      }
      const svcMatch = pathname.match(/^\/api\/services\/(\d+)$/);
      if (svcMatch && method === 'DELETE') {
        const id = Number(svcMatch[1]);
        db.prepare('DELETE FROM services WHERE id = ? AND uid = ?').run(id, uid);
        return sendJson(res, 200, { ok: true });
      }

      // Clients CRUD & Loyalty Redeem
      if (pathname === '/api/clients' && method === 'GET') {
        const q = cleanStr(parsedUrl.searchParams.get('q') || '', 80);
        const rows = q
          ? db
              .prepare('SELECT * FROM clients WHERE uid = ? AND (name LIKE ? OR phone LIKE ?) ORDER BY id DESC')
              .all(uid, `%${q}%`, `%${q}%`)
          : db.prepare('SELECT * FROM clients WHERE uid = ? ORDER BY id DESC').all(uid);
        return sendJson(res, 200, { ok: true, clients: rows });
      }
      if (pathname === '/api/clients' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (!name) return sendJson(res, 400, { error: 'Nome do cliente é obrigatório.' });
        const phone = cleanStr(body.phone, 30);
        const notes = cleanStr(body.notes, 240);
        const info = db
          .prepare('INSERT INTO clients (uid, name, phone, notes, loyalty_points, total_visits, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)')
          .run(uid, name, phone, notes, nowIso());
        return sendJson(res, 201, {
          ok: true,
          client: db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(info.lastInsertRowid))
        });
      }
      const redeemMatch = pathname.match(/^\/api\/clients\/(\d+)\/redeem$/);
      if (redeemMatch && method === 'POST') {
        const clientId = Number(redeemMatch[1]);
        const settings = db.prepare('SELECT loyalty_target FROM shop_settings WHERE uid = ?').get(uid);
        const target = settings ? settings.loyalty_target : 10;
        const client = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(clientId, uid);
        if (!client) return sendJson(res, 404, { error: 'Cliente não encontrado.' });
        if (client.loyalty_points < target) {
          return sendJson(res, 400, { error: `Pontos insuficientes (${client.loyalty_points}/${target}).` });
        }
        db.prepare('UPDATE clients SET loyalty_points = loyalty_points - ? WHERE id = ? AND uid = ?').run(target, clientId, uid);
        const updated = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
        return sendJson(res, 200, { ok: true, redeemed_points: target, client: updated });
      }

      // Appointments CRUD + Anti-conflict + Atomic Completion
      if (pathname === '/api/appointments' && method === 'GET') {
        const dateFilter = cleanStr(parsedUrl.searchParams.get('date') || '', 10);
        const barberFilter = toInt(parsedUrl.searchParams.get('barber_id'), 0);
        let sql = `
          SELECT a.*,
                 b.name AS barber_name,
                 c.name AS client_name, c.phone AS client_phone, c.loyalty_points AS client_points,
                 s.name AS service_name
          FROM appointments a
          JOIN barbers b ON b.id = a.barber_id
          JOIN clients c ON c.id = a.client_id
          JOIN services s ON s.id = a.service_id
          WHERE a.uid = ?`;
        const params = [uid];
        if (dateFilter) {
          sql += ' AND substr(a.scheduled_at, 1, 10) = ?';
          params.push(dateFilter);
        }
        if (barberFilter > 0) {
          sql += ' AND a.barber_id = ?';
          params.push(barberFilter);
        }
        sql += ' ORDER BY a.scheduled_at ASC';
        const rows = db.prepare(sql).all(...params);
        const settings = db.prepare('SELECT shop_name FROM shop_settings WHERE uid = ?').get(uid);
        const shopLabel = settings ? settings.shop_name : user.shop_name;
        const enriched = rows.map((r) => {
          const dtHuman = r.scheduled_at.replace('T', ' às ');
          const msg = `Olá ${r.client_name}! Confirmando seu horário de ${r.service_name} com ${r.barber_name} na ${shopLabel} em ${dtHuman}. Te esperamos!`;
          return { ...r, whatsapp_url: formatWaLink(r.client_phone, msg) };
        });
        return sendJson(res, 200, { ok: true, appointments: enriched });
      }

      if (pathname === '/api/appointments' && method === 'POST') {
        const body = await readJsonBody(req);
        const barberId = toInt(body.barber_id, 0);
        const clientId = toInt(body.client_id, 0);
        const serviceId = toInt(body.service_id, 0);
        const scheduledAt = cleanStr(body.scheduled_at, 25);
        const notes = cleanStr(body.notes, 200);

        const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND uid = ?').get(barberId, uid);
        const client = db.prepare('SELECT * FROM clients WHERE id = ? AND uid = ?').get(clientId, uid);
        const service = db.prepare('SELECT * FROM services WHERE id = ? AND uid = ?').get(serviceId, uid);
        if (!barber || !client || !service) {
          return sendJson(res, 404, { error: 'Barbeiro, cliente ou serviço não encontrado.' });
        }
        const startMs = parseIsoMs(scheduledAt);
        if (!Number.isFinite(startMs)) {
          return sendJson(res, 400, { error: 'Data/hora inválida. Use formato YYYY-MM-DDTHH:MM.' });
        }
        const durationMin = Math.max(5, toInt(body.duration_min, service.duration_min));
        const priceCents = body.price_cents !== undefined ? Math.max(0, toInt(body.price_cents, service.price_cents)) : service.price_cents;
        const endMs = startMs + durationMin * 60000;

        const conflict = hasBarberConflict(uid, barberId, startMs, endMs);
        if (conflict.conflict) {
          return sendJson(res, 409, {
            error:
              conflict.type === 'block'
                ? `Horário bloqueado para ${barber.name}: ${conflict.reason}.`
                : `Conflito de horário: ${barber.name} já possui agendamento nesse intervalo.`,
            conflict
          });
        }

        const info = db
          .prepare(
            `INSERT INTO appointments (uid, barber_id, client_id, service_id, scheduled_at, duration_min, price_cents, commission_pct, status, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?)`
          )
          .run(uid, barberId, clientId, serviceId, scheduledAt, durationMin, priceCents, barber.commission_pct, notes, nowIso());
        return sendJson(res, 201, {
          ok: true,
          appointment: db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(info.lastInsertRowid))
        });
      }

      const completeMatch = pathname.match(/^\/api\/appointments\/(\d+)\/complete$/);
      if (completeMatch && method === 'POST') {
        const apptId = Number(completeMatch[1]);
        const body = await readJsonBody(req);
        const paymentMethod = ['pix', 'dinheiro', 'cartao_debito', 'cartao_credito'].includes(body.payment_method)
          ? body.payment_method
          : 'pix';

        db.exec('BEGIN IMMEDIATE');
        try {
          const appt = db.prepare('SELECT * FROM appointments WHERE id = ? AND uid = ?').get(apptId, uid);
          if (!appt) {
            db.exec('ROLLBACK');
            return sendJson(res, 404, { error: 'Agendamento não encontrado.' });
          }
          if (appt.status === 'concluido') {
            db.exec('ROLLBACK');
            return sendJson(res, 409, { error: 'Agendamento já concluído.' });
          }
          if (appt.status === 'cancelado') {
            db.exec('ROLLBACK');
            return sendJson(res, 409, { error: 'Agendamento cancelado não pode ser concluído.' });
          }

          const svc = db.prepare('SELECT name FROM services WHERE id = ?').get(appt.service_id);
          const cli = db.prepare('SELECT name FROM clients WHERE id = ?').get(appt.client_id);
          const commissionCents = Math.round((appt.price_cents * appt.commission_pct) / 100);
          const ts = nowIso();

          db.prepare(
            "UPDATE appointments SET status = 'concluido', commission_cents = ?, completed_at = ? WHERE id = ? AND uid = ?"
          ).run(commissionCents, ts, apptId, uid);

          const cashInfo = db
            .prepare(
              `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, barber_id, commission_cents, appointment_id, occurred_at, created_at)
               VALUES (?, 'entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              uid,
              `${svc ? svc.name : 'Serviço'} — ${cli ? cli.name : 'Cliente'}`,
              appt.price_cents,
              paymentMethod,
              appt.barber_id,
              commissionCents,
              apptId,
              ts,
              ts
            );

          db.prepare(
            'UPDATE clients SET loyalty_points = loyalty_points + 1, total_visits = total_visits + 1 WHERE id = ? AND uid = ?'
          ).run(appt.client_id, uid);

          db.exec('COMMIT');

          const updatedClient = db.prepare('SELECT * FROM clients WHERE id = ?').get(appt.client_id);
          const settings = db.prepare('SELECT loyalty_target FROM shop_settings WHERE uid = ?').get(uid);
          const target = settings ? settings.loyalty_target : 10;

          return sendJson(res, 200, {
            ok: true,
            appointment_id: apptId,
            cash_entry_id: Number(cashInfo.lastInsertRowid),
            price_cents: appt.price_cents,
            commission_cents: commissionCents,
            net_shop_cents: appt.price_cents - commissionCents,
            client: updatedClient,
            free_cut_ready: updatedClient.loyalty_points >= target
          });
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }
      }

      const cancelMatch = pathname.match(/^\/api\/appointments\/(\d+)\/cancel$/);
      if (cancelMatch && method === 'POST') {
        const apptId = Number(cancelMatch[1]);
        const r = db
          .prepare("UPDATE appointments SET status = 'cancelado' WHERE id = ? AND uid = ? AND status != 'concluido'")
          .run(apptId, uid);
        if (!r.changes) return sendJson(res, 404, { error: 'Agendamento não encontrado ou já concluído.' });
        return sendJson(res, 200, { ok: true });
      }

      // Cash Entries
      if (pathname === '/api/cash' && method === 'GET') {
        const rows = db
          .prepare(
            `SELECT c.*, b.name AS barber_name
             FROM cash_entries c LEFT JOIN barbers b ON b.id = c.barber_id
             WHERE c.uid = ? ORDER BY c.occurred_at DESC, c.id DESC LIMIT 100`
          )
          .all(uid);
        return sendJson(res, 200, { ok: true, entries: rows });
      }
      if (pathname === '/api/cash' && method === 'POST') {
        const body = await readJsonBody(req);
        const type = body.type === 'saida' ? 'saida' : 'entrada';
        const category = cleanStr(body.category || (type === 'saida' ? 'despesa' : 'avulso'), 40);
        const description = cleanStr(body.description, 160);
        const amountCents = toInt(body.amount_cents, -1);
        const paymentMethod = ['pix', 'dinheiro', 'cartao_debito', 'cartao_credito'].includes(body.payment_method)
          ? body.payment_method
          : 'pix';
        if (!description || amountCents <= 0) {
          return sendJson(res, 400, { error: 'Descrição e valor em centavos (> 0) são obrigatórios.' });
        }
        const ts = nowIso();
        const info = db
          .prepare(
            `INSERT INTO cash_entries (uid, type, category, description, amount_cents, payment_method, occurred_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(uid, type, category, description, amountCents, paymentMethod, ts, ts);
        return sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }

      // Inventory + Atomic Adjust (prevents negative stock)
      if (pathname === '/api/inventory' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM inventory WHERE uid = ? ORDER BY (qty <= min_qty) DESC, name ASC').all(uid);
        return sendJson(res, 200, { ok: true, items: rows });
      }
      if (pathname === '/api/inventory' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 100);
        if (!name) return sendJson(res, 400, { error: 'Nome do produto é obrigatório.' });
        const sku = cleanStr(body.sku, 40);
        const qty = Math.max(0, toInt(body.qty, 0));
        const minQty = Math.max(0, toInt(body.min_qty, 3));
        const costCents = Math.max(0, toInt(body.cost_cents, 0));
        const saleCents = Math.max(0, toInt(body.sale_cents, 0));
        const ts = nowIso();
        const info = db
          .prepare(
            'INSERT INTO inventory (uid, name, sku, qty, min_qty, cost_cents, sale_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(uid, name, sku, qty, minQty, costCents, saleCents, ts, ts);
        return sendJson(res, 201, {
          ok: true,
          item: db.prepare('SELECT * FROM inventory WHERE id = ?').get(Number(info.lastInsertRowid))
        });
      }
      const invAdjMatch = pathname.match(/^\/api\/inventory\/(\d+)\/adjust$/);
      if (invAdjMatch && method === 'POST') {
        const itemId = Number(invAdjMatch[1]);
        const body = await readJsonBody(req);
        const delta = toInt(body.delta, 0);
        const reason = cleanStr(body.reason || 'Movimentação de estoque', 120);
        if (delta === 0) return sendJson(res, 400, { error: 'Informe delta diferente de 0.' });

        db.exec('BEGIN IMMEDIATE');
        try {
          const item = db.prepare('SELECT * FROM inventory WHERE id = ? AND uid = ?').get(itemId, uid);
          if (!item) {
            db.exec('ROLLBACK');
            return sendJson(res, 404, { error: 'Item não encontrado.' });
          }
          const nextQty = item.qty + delta;
          if (nextQty < 0) {
            db.exec('ROLLBACK');
            return sendJson(res, 400, { error: 'STOCK_NEGATIVE_NOT_ALLOWED', current_qty: item.qty });
          }
          const ts = nowIso();
          db.prepare('UPDATE inventory SET qty = ?, updated_at = ? WHERE id = ? AND uid = ?').run(nextQty, ts, itemId, uid);
          db.prepare(
            'INSERT INTO inventory_movements (uid, item_id, delta, reason, qty_after, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(uid, itemId, delta, reason, nextQty, ts);
          db.exec('COMMIT');
          return sendJson(res, 200, { ok: true, item: db.prepare('SELECT * FROM inventory WHERE id = ?').get(itemId) });
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }
      }

      // Chair Pix Charge (uses barbershop's own configured Pix key)
      if (pathname === '/api/pix/charge' && method === 'POST') {
        const body = await readJsonBody(req);
        const settings = db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid);
        const key = cleanStr(body.key || (settings && settings.pix_key) || '', 100);
        if (!key) {
          return sendJson(res, 400, { error: 'Configure a chave Pix da sua barbearia em Configurações antes de cobrar clientes.' });
        }
        const merchantName = cleanStr(body.merchant_name || (settings && settings.pix_merchant_name) || user.shop_name, 25);
        const merchantCity = cleanStr(body.merchant_city || (settings && settings.pix_city) || 'BRASIL', 15);
        const amountCents = Math.max(0, toInt(body.amount_cents, 0));
        const txid = cleanStr(body.txid || `BARBER${Date.now().toString().slice(-6)}`, 25);
        const brCode = buildPixBrCode({ key, merchantName, merchantCity, amountCents, txid });
        return sendJson(res, 200, { ok: true, br_code: brCode, key, merchant_name: merchantName, amount_cents: amountCents, txid });
      }

      // LGPD Full JSON Export
      if (pathname === '/api/export/json' && method === 'GET') {
        const dump = {
          exported_at: nowIso(),
          app: 'UltraBarber',
          version: APP_VERSION,
          user: { id: user.id, email: user.email, name: user.name, shop_name: user.shop_name, plan: user.plan },
          settings: db.prepare('SELECT * FROM shop_settings WHERE uid = ?').get(uid),
          barbers: db.prepare('SELECT * FROM barbers WHERE uid = ?').all(uid),
          services: db.prepare('SELECT * FROM services WHERE uid = ?').all(uid),
          clients: db.prepare('SELECT * FROM clients WHERE uid = ?').all(uid),
          appointments: db.prepare('SELECT * FROM appointments WHERE uid = ?').all(uid),
          cash_entries: db.prepare('SELECT * FROM cash_entries WHERE uid = ?').all(uid),
          inventory: db.prepare('SELECT * FROM inventory WHERE uid = ?').all(uid)
        };
        return sendJson(res, 200, dump);
      }

      return sendJson(res, 404, { error: 'API_ENDPOINT_NOT_FOUND' });
    }

    // Static assets / PWA
    if (method === 'GET' || method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    return sendJson(res, status, { error: err.message || 'INTERNAL_SERVER_ERROR' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`UltraBarber v${APP_VERSION} online em http://${HOST}:${PORT} (DB: ${DB_PATH})`);
  });
}

module.exports = { server, db, OFFICIAL_NEXUS_PIX, APP_VERSION };
