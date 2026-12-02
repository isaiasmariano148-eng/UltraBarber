'use strict';

const crypto = require('node:crypto');

const TRIAL_DAYS = 15;
const OFFLINE_WARN_DAYS = 90;
const OFFLINE_DEGRADE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const GITHUB_RELEASES_API = 'https://api.github.com/repos/isaiasmariano148-eng/UltraBarber/releases/latest';

// Server-side integrity secret (derived from machine/app seed + env override)
const LICENSE_SECRET = process.env.UB_LICENSE_SECRET || 'nexus-ultrabarber-hmac-v2-2026-integrity-seal';

const PLANS_CATALOG = Object.freeze([
  {
    id: 'free',
    name: 'Free Autônomo',
    price_cents: 0,
    period: 'mensal (após 15 dias grátis)',
    max_shops: 1,
    max_barbers: 1,
    max_clients: 30,
    monthly_cash_limit_cents: 200000, // R$ 2.000,00
    badge: 'Gratuito permanente',
    features: [
      'Trial completo de 15 dias em todas as funções',
      'Após 15 dias: 1 barbeiro, até 30 clientes e caixa até R$ 2.000/mês',
      'Agenda anti-conflito + Pix na cadeira + WhatsApp 1-clique',
      'Nunca apaga seus dados no downgrade'
    ]
  },
  {
    id: 'pro',
    name: 'Pro Barbearia',
    price_cents: 2990,
    period: 'mensal',
    max_shops: 1,
    max_barbers: 5,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: 'Mais escolhido',
    features: [
      '1 barbearia · até 5 barbeiros com código próprio e Portal QR',
      'Clientes e fluxo de caixa ilimitados',
      'Baixa de comissão via QR Code temporário (3 min) com comprovante',
      'Estoque com leitor de código de barras/QR + Senha Mestra'
    ]
  },
  {
    id: 'equipe',
    name: 'Equipe Master',
    price_cents: 5990,
    period: 'mensal',
    max_shops: 1,
    max_barbers: 15,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: 'Alta movimentação',
    features: [
      '1 barbearia · até 15 barbeiros simultâneos',
      'Histórico imutável de comissões + impressão de extratos',
      'Logo personalizada + 5 temas exclusivos + Webhook WhatsApp',
      'Sem fidelidade — cancele quando quiser'
    ]
  },
  {
    id: 'empresas',
    name: 'Empresas / Rede Modular',
    price_cents: 9990,
    period: 'mensal (base 2 barbearias)',
    max_shops: 10,
    max_barbers: 30,
    max_clients: 999999,
    monthly_cash_limit_cents: 999999999,
    badge: 'Multi-unidades sob medida',
    modular: true,
    features: [
      'Escolha 2, 3, 5 ou 10 barbearias sob o mesmo controle',
      'Adicione barbeiros extras por unidade (+R$ 9,90/barbeiro extra)',
      'Painel consolidado de comissões, estoque e auditoria',
      'Suporte prioritário no ecossistema Nexus IA by BeFree'
    ]
  }
]);

function calculateModularEnterprisePrice({ shopsCount = 2, extraBarbers = 0 }) {
  const shops = Math.max(2, Math.min(20, Math.trunc(Number(shopsCount) || 2)));
  const extras = Math.max(0, Math.min(200, Math.trunc(Number(extraBarbers) || 0)));
  // Base 2 shops = R$ 99,90 (includes 5 barbers per shop = 10 total). Each extra shop = +R$ 39,90 (+5 barbers). Each extra barber = +R$ 9,90.
  const baseCents = 9990 + (shops - 2) * 3990 + extras * 990;
  return {
    shops_count: shops,
    included_barbers: shops * 5,
    extra_barbers: extras,
    total_barbers: shops * 5 + extras,
    total_price_cents: baseCents
  };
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

function evaluateLicense(rec, nowMs = Date.now()) {
  if (!rec) {
    return {
      status: 'ok',
      effective_plan: 'trial',
      trial_active: true,
      trial_days_left: TRIAL_DAYS,
      offline_days: 0,
      fraud_blocked: false,
      limits: { max_barbers: 15, max_clients: 999999, monthly_cash_limit_cents: 999999999 },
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
      trial_active: false,
      trial_days_left: 0,
      offline_days: 0,
      fraud_blocked: true,
      incident_code: sigMismatch ? 'UB-SEC-HMAC' : clockRollback ? 'UB-SEC-CLOCK' : 'UB-SEC-FLAG',
      limits: { max_barbers: 0, max_clients: 0, monthly_cash_limit_cents: 0 },
      notice:
        'Alerta de segurança: detectada inconsistência de integridade ou relógio na licença. Operações sensíveis bloqueadas até verificação com o suporte oficial.'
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

  const planDef = PLANS_CATALOG.find((p) => p.id === (effectivePlan === 'trial' ? 'equipe' : effectivePlan)) || PLANS_CATALOG[0];

  return {
    status,
    effective_plan: effectivePlan,
    trial_active: trialActive,
    trial_days_left: trialDaysLeft,
    offline_days: offlineDays,
    fraud_blocked: false,
    limits: {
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
  signLicenseRecord,
  evaluateLicense,
  checkRemoteUpdate,
  getUpdateCache: () => updateCache
};
