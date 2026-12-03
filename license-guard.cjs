'use strict';

const crypto = require('node:crypto');

const TRIAL_DAYS = 15;
const OFFLINE_WARN_DAYS = 90;
const OFFLINE_DEGRADE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const GITHUB_RELEASES_API = 'https://api.github.com/repos/isaiasmariano148-eng/UltraBarber/releases/latest';
const LICENSE_SECRET = process.env.UB_LICENSE_SECRET || 'nexus-ultrabarber-hmac-v2-2026-integrity-seal';

const PLANS_CATALOG = Object.freeze([
  {
    id: 'free',
    name: 'Free Autônomo',
    price_cents: 0,
    period: 'mensal (após 15 dias grátis)',
    max_shops: 1,
    max_barbers: 1,
    max_clients: 25,
    monthly_cash_limit_cents: 150000, // R$ 1.500,00
    badge: 'Gratuito permanente',
    features: [
      '15 dias grátis completos para testar tudo',
      'Após 15 dias: 1 barbeiro, até 25 clientes e caixa até R$ 1.500/mês',
      'Agenda anti-conflito + Pix na cadeira + WhatsApp 1-clique',
      'Downgrade automático sem apagar nenhum dado'
    ]
  },
  {
    id: 'pro',
    name: 'Pro Barbearia',
    price_cents: 2990,
    period: 'mensal',
    max_shops: 1,
    max_barbers: 4,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: 'Mais escolhido',
    features: [
      '1 barbearia · até 4 barbeiros com código próprio e Portal QR',
      'Clientes e fluxo de caixa ilimitados',
      'Baixa de comissão QR (3 min) + comprovante SHA-256',
      'Estoque com leitor de código de barras/QR + Senha Mestra'
    ]
  },
  {
    id: 'master',
    name: 'Master Barbearia',
    price_cents: 5990,
    period: 'mensal',
    max_shops: 1,
    max_barbers: 10,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: 'Alta demanda',
    features: [
      '1 barbearia · até 10 barbeiros simultâneos',
      'Cobrança pendente com vencimento + página /pay com logo',
      'Alertas de vencimento + Webhook WhatsApp automático',
      'Logo própria, 5 temas, extratos imprimíveis e auditoria'
    ]
  },
  {
    id: 'empresas',
    name: 'Empresas / Rede Modular',
    price_cents: 8990,
    period: 'mensal (base 2 barbearias)',
    max_shops: 40,
    max_barbers: 200,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: '2 a 40 barbearias',
    modular: true,
    features: [
      'De 2 até 40 barbearias sob 1 conta central (unidades isoladas)',
      'Cada nova barbearia já inclui barbeiros proporcionais grátis',
      'Barbeiros extras com desconto progressivo + bônus a cada 5',
      'Distribuição justa de cotas por unidade e controle anti-abuso'
    ]
  }
]);

function calculateModularEnterprisePrice({ shopsCount = 2, extraBarbers = 0 }) {
  const shops = Math.max(2, Math.min(40, Math.trunc(Number(shopsCount) || 2)));
  const extras = Math.max(0, Math.min(300, Math.trunc(Number(extraBarbers) || 0)));

  // Proportional included barbers per shop (rewards growing networks!)
  // 2-4 shops: 3 barbers/shop | 5-9 shops: 4 barbers/shop | 10-40 shops: 5 barbers/shop
  const barbersPerShop = shops >= 10 ? 5 : shops >= 5 ? 4 : 3;
  const includedBarbers = shops * barbersPerShop;

  // Base 2 shops = R$ 89,90; each extra shop = +R$ 19,90 (discounted to R$ 14,90 from 10th shop onward)
  let shopsPriceCents = 8990;
  if (shops > 2) {
    const tier1 = Math.min(shops, 9) - 2;
    const tier2 = Math.max(0, shops - 9);
    shopsPriceCents += tier1 * 1990 + tier2 * 1490;
  }

  // Extra barbers: R$ 9,90 each up to 3; R$ 7,90 each from 4+ AND 1 free bonus barber for every 5 paid extras!
  const freeBonusBarbers = Math.floor(extras / 5);
  const unitExtraCents = extras >= 4 ? 790 : 990;
  const extraPriceCents = extras * unitExtraCents;

  return {
    shops_count: shops,
    barbers_per_shop_included: barbersPerShop,
    included_barbers: includedBarbers,
    extra_barbers_paid: extras,
    free_bonus_barbers: freeBonusBarbers,
    total_barbers: includedBarbers + extras + freeBonusBarbers,
    unit_extra_price_cents: unitExtraCents,
    total_price_cents: shopsPriceCents + extraPriceCents
  };
}

function isChristmasSeason(nowDate = new Date()) {
  const month = nowDate.getMonth() + 1; // 1-12
  const day = nowDate.getDate();
  return month === 12 && day >= 20 && day <= 26;
}

function signLicenseRecord(rec) {
  const payload = [
    rec.uid,
    rec.plan,
    rec.trial_ends_at,
    rec.last_online_check_at,
    rec.last_seen_epoch_ms,
    rec.fraud_flag ? 1 : 0
  ].join('|');
  return crypto.createHmac('sha256', LICENSE_SECRET).update(payload).digest('hex');
}

function evaluateLicense(rec, nowMs = Date.now(), { ownerFull = false } = {}) {
  if (ownerFull) {
    return {
      status: 'owner_full',
      effective_plan: 'owner_full',
      owner_full: true,
      trial_active: false,
      trial_days_left: 0,
      offline_days: 0,
      fraud_blocked: false,
      limits: { max_shops: 40, max_barbers: 500, max_clients: 999999, monthly_cash_limit_cents: 999999999 },
      notice: ''
    };
  }
  if (!rec) {
    return {
      status: 'ok',
      effective_plan: 'trial',
      owner_full: false,
      trial_active: true,
      trial_days_left: TRIAL_DAYS,
      offline_days: 0,
      fraud_blocked: false,
      limits: { max_shops: 1, max_barbers: 10, max_clients: 999999, monthly_cash_limit_cents: 999999999 },
      notice: ''
    };
  }

  const expectedSig = signLicenseRecord(rec);
  const sigMismatch = rec.integrity_sig !== expectedSig;
  const clockRollback = rec.last_seen_epoch_ms > 0 && nowMs + DAY_MS < rec.last_seen_epoch_ms;

  if (rec.fraud_flag || sigMismatch || clockRollback) {
    return {
      status: 'blocked_fraud',
      effective_plan: 'blocked',
      owner_full: false,
      trial_active: false,
      trial_days_left: 0,
      offline_days: 0,
      fraud_blocked: true,
      incident_code: sigMismatch ? 'UB-SEC-HMAC' : clockRollback ? 'UB-SEC-CLOCK' : 'UB-SEC-FLAG',
      limits: { max_shops: 0, max_barbers: 0, max_clients: 0, monthly_cash_limit_cents: 0 },
      notice: 'Alerta de segurança: detectada inconsistência de integridade ou relógio na licença. Operações sensíveis bloqueadas até verificação com o suporte oficial.'
    };
  }

  const lastCheckMs = Date.parse(rec.last_online_check_at || '') || nowMs;
  const offlineDays = Math.max(0, Math.floor((nowMs - lastCheckMs) / DAY_MS));
  const trialEndsMs = Date.parse(rec.trial_ends_at || '') || 0;
  const trialActive = rec.plan === 'free' && nowMs < trialEndsMs;
  const trialDaysLeft = trialActive ? Math.max(1, Math.ceil((trialEndsMs - nowMs) / DAY_MS)) : 0;

  let effectivePlan = trialActive ? 'trial' : rec.plan || 'free';
  let status = 'ok';
  let notice = '';

  if (offlineDays > OFFLINE_DEGRADE_DAYS) {
    status = 'offline_degraded';
    effectivePlan = 'free';
    notice = `App há ${offlineDays} dias sem verificação online. Modo reduzido para Free até conectar à internet e atualizar.`;
  } else if (offlineDays >= OFFLINE_WARN_DAYS) {
    status = 'offline_warning';
    notice = `Conecte à internet para verificar atualizações (${offlineDays} dias offline). O aplicativo poderá ser reduzido/bloqueado se permanecer sem atualização.`;
  }

  const planLookupId = effectivePlan === 'trial' ? 'master' : effectivePlan === 'equipe' ? 'master' : effectivePlan;
  const planDef = PLANS_CATALOG.find((p) => p.id === planLookupId) || PLANS_CATALOG[0];

  return {
    status,
    effective_plan: effectivePlan,
    owner_full: false,
    trial_active: trialActive,
    trial_days_left: trialDaysLeft,
    offline_days: offlineDays,
    fraud_blocked: false,
    limits: {
      max_shops: planDef.max_shops,
      max_barbers: planDef.max_barbers,
      max_clients: planDef.max_clients,
      monthly_cash_limit_cents: planDef.monthly_cash_limit_cents
    },
    notice
  };
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

let updateCache = {
  checked_at: null,
  online: false,
  latest_version: null,
  release_url: 'https://github.com/isaiasmariano148-eng/UltraBarber/releases',
  update_available: false
};

async function checkRemoteUpdate(currentVersion) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      headers: { 'User-Agent': `UltraBarber/${currentVersion}`, Accept: 'application/vnd.github+json' },
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    const data = await res.json();
    const latest = String(data.tag_name || currentVersion).replace(/^v/, '');
    updateCache = {
      checked_at: new Date().toISOString(),
      online: true,
      latest_version: latest,
      release_url: data.html_url || updateCache.release_url,
      update_available: compareSemver(latest, currentVersion) > 0
    };
    return updateCache;
  } catch {
    updateCache = { ...updateCache, checked_at: new Date().toISOString(), online: false };
    return updateCache;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  TRIAL_DAYS,
  OFFLINE_WARN_DAYS,
  OFFLINE_DEGRADE_DAYS,
  PLANS_CATALOG,
  calculateModularEnterprisePrice,
  isChristmasSeason,
  signLicenseRecord,
  evaluateLicense,
  checkRemoteUpdate,
  getUpdateCache: () => updateCache
};
