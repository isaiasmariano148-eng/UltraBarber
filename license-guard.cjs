'use strict';

const crypto = require('node:crypto');

const TRIAL_DAYS = 15;
const OFFLINE_WARN_DAYS = 90;
const OFFLINE_DEGRADE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const GITHUB_RELEASES_API = 'https://api.github.com/repos/isaiasmariano148-eng/UltraBarber/releases/latest';
const LICENSE_SECRET = process.env.UB_LICENSE_SECRET || 'nexus-ultrabarber-hmac-v2-2026-integrity-seal';

function getSeasonalPromoLabel(now = new Date()) {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  if (m === 12 && d <= 25) return '🎄 Promoção de Natal · Tempo limitado';
  if ((m === 12 && d >= 26) || (m === 1 && d <= 10)) return '🎆 Promoção de Ano Novo · Tempo limitado';
  return '⚡ Promoção por tempo limitado';
}

const BOOSTER_PACKAGES = Object.freeze([
  {
    id: 'turbo_solo',
    name: 'Super Turbo Solo',
    target_plan: 'free',
    target_label: 'Exclusivo Plano Free',
    original_price_cents: 1490,
    price_cents: 1290,
    icon: '/badges/badge-rocket.svg',
    summary: '+4 marcações/dia (12/dia) · Agendar até 7 dias antes · Caixa até R$ 3.500/mês',
    details: 'No Free o cliente só agenda até 3 dias antes; com este pacote ele pode marcar com até 7 dias de antecedência, além de ampliar o limite diário (12/dia) e de caixa (mantendo 1 barbeiro e 1 loja).'
  },
  {
    id: 'impulso_loja_unica',
    name: 'Impulso Loja Única',
    target_plan: 'plus',
    target_label: 'Exclusivo Plano Plus',
    original_price_cents: 1890,
    price_cents: 1490,
    icon: '/badges/badge-dollar.jpg',
    summary: '+1 barbeiro (total 4) · +10 marcações/dia (30/dia) · Caixa até R$ 11.000/mês',
    details: 'Ideal para barbearia única de movimento forte que ainda não precisa abrir filial.'
  },
  {
    id: 'equipe_canal_pro',
    name: 'Equipe & Canal Pro',
    target_plan: 'pro',
    target_label: 'Exclusivo Plano Pro',
    original_price_cents: 1990,
    price_cents: 1690,
    icon: '/badges/badge-tiger.jpg',
    summary: '+2 barbeiros fixos (1/loja) · +1 WhatsApp extra · +1 Sócio',
    details: 'Reforça a equipe e atendimento no plano Pro sem precisar migrar ainda para 4 lojas.'
  },
  {
    id: 'filial_ponte',
    name: 'Filial Ponte Pro',
    target_plan: 'pro',
    target_label: 'Exclusivo Plano Pro',
    original_price_cents: 2990,
    price_cents: 2490,
    icon: '/badges/badge-bear.jpg',
    summary: '+1 filial extra (teto 3 lojas) · +3 barbeiros fixos · +1 Subgerente Local',
    details: 'Adiciona uma 3ª unidade com subgerente local mantendo o plano Pro.'
  },
  {
    id: 'expansao_master',
    name: 'Expansão Master',
    target_plan: 'master',
    target_label: 'Exclusivo Plano Master',
    original_price_cents: 4990,
    price_cents: 3490,
    icon: '/badges/badge-lion.jpg',
    summary: '+1 filial extra (teto 5 lojas) · +1 Subgerente Geral · +1 Sócio-Gerente',
    details: 'Inclui Subgerente Geral e 5ª unidade no Master em um único pacote fixo (sem taxas avulsas).'
  },
  {
    id: 'escala_rede',
    name: 'Escala Rede Enterprise',
    target_plan: 'enterprise',
    target_label: 'Exclusivo Enterprise',
    original_price_cents: 3990,
    price_cents: 2990,
    icon: '/badges/badge-crown.jpg',
    summary: '+1 filial extra · +2 barbeiros realocáveis · +2 WhatsApps (acumulável)',
    details: 'Expansão modular ilimitada para redes acima de 6 barbearias com barbeiros realocáveis.'
  }
]);

const PLANS_CATALOG = Object.freeze([
  {
    id: 'free',
    name: 'Free Autônomo',
    original_price_cents: 0,
    price_cents: 0,
    icon: '/badges/badge-scissors.jpg',
    referral_rule: 'Convide até 5 amigos pelo seu link: quando seu amigo usar o app por pelo menos 15 dias e avaliar, você ganha +15 dias grátis completos por amigo!',
    period: 'mensal (após 15 dias grátis)',
    color_theme: 'slate',
    fx_style: 'calm',
    max_shops: 1,
    max_barbers: 1,
    max_clients: 25,
    max_daily_bookings: 8,
    max_advance_days: 3,
    max_partners: 0,
    max_submanagers_local: 0,
    max_submanagers_general: 0,
    whatsapp_numbers: 0,
    monthly_cash_limit_cents: 150000,
    online_pix_enabled: false,
    online_card_gateway_enabled: false,
    badge: 'Gratuito permanente',
    features: [
      '15 dias grátis completos para testar tudo',
      'Após 15 dias: 1 barbeiro, até 8 marcações/dia (máx. 3 dias antecedência)',
      'Caixa até R$ 1.500/mês · Recebimento presencial na barbearia (na hora)',
      'Sem pagamento online (Pix/Cartão) e sem WhatsApp automático após o teste'
    ]
  },
  {
    id: 'plus',
    name: 'Plus Barbearia',
    original_price_cents: 3990,
    price_cents: 2490,
    icon: '/badges/badge-clipper.jpg',
    period: 'mensal',
    color_theme: 'blue',
    fx_style: 'flames',
    max_shops: 1,
    max_barbers: 3,
    max_clients: 999999,
    max_daily_bookings: 20,
    max_advance_days: 30,
    max_partners: 1,
    max_submanagers_local: 0,
    max_submanagers_general: 0,
    whatsapp_numbers: 1,
    monthly_cash_limit_cents: 700000,
    online_pix_enabled: true,
    online_card_gateway_enabled: false,
    stripe_checkout_url: 'https://buy.stripe.com/cNibJ36Nt6Ox3dJ53V9ws09',
    badge: 'Básico Completo',
    features: [
      '1 barbearia · até 3 barbeiros · 1 sócio · 1 WhatsApp automático',
      'Pix Direto no App (chave própria no agendamento online + comprovante)',
      'Até 20 marcações/dia · gestão de caixa até R$ 7.000/mês',
      'Comissões separadas + Tabela de Sócios + Pacote Impulso opcional'
    ]
  },
  {
    id: 'pro',
    name: 'Pro Barbearia',
    original_price_cents: 6990,
    price_cents: 4490,
    icon: '/badges/badge-barber-pole.jpg',
    period: 'mensal',
    color_theme: 'neon-green',
    fx_style: 'vapor',
    max_shops: 2,
    max_barbers: 6,
    barbers_per_shop_fixed: 3,
    max_clients: 999999,
    max_daily_bookings: 9999,
    max_advance_days: 365,
    max_partners: 2,
    max_submanagers_local: 1,
    max_submanagers_general: 0,
    whatsapp_numbers: 2,
    monthly_cash_limit_cents: 999999999,
    online_pix_enabled: true,
    online_card_gateway_enabled: true,
    stripe_checkout_url: 'https://buy.stripe.com/dRm6oJdbR7SB3dJ0NF9ws0a',
    badge: 'Mais escolhido',
    features: [
      'Até 2 barbearias (Sede + 1 Filial) · 3 barbeiros fixos por unidade',
      'Pix Direto + Cartão Online (Mercado Pago, InfinitePay, PagBank, Stone, SumUp)',
      'Marcações e caixa ilimitados · 2 sócios · 1 Subgerente Local incluso',
      '1 WhatsApp automático/unidade · Portal QR + Estoque + Pacotes Turbo'
    ]
  },
  {
    id: 'master',
    name: 'Master Rede',
    original_price_cents: 9990,
    price_cents: 7990,
    icon: '/badges/badge-lion.jpg',
    period: 'mensal',
    color_theme: 'gold',
    fx_style: 'lightning',
    max_shops: 4,
    max_barbers: 16,
    barbers_per_shop_fixed: 4,
    max_clients: 999999,
    max_daily_bookings: 9999,
    max_advance_days: 365,
    max_partners: 2,
    max_submanagers_local: 1,
    max_submanagers_general: 0,
    whatsapp_numbers: 8,
    monthly_cash_limit_cents: 999999999,
    online_pix_enabled: true,
    online_card_gateway_enabled: true,
    stripe_checkout_url: 'https://buy.stripe.com/bJeeVf9ZF5KtbKfcwn9ws0b',
    badge: 'Sede & Filiais',
    features: [
      'Até 4 barbearias · Gerente + 3 barbeiros fixos por unidade',
      'Pix Direto + Cartão Online conjugado por filial (operadora própria)',
      '2 sócios / sócio-gerentes · 1 Subgerente incluso · 2 WhatsApps/loja',
      'Relatório automático Sede/Filiais + Expansão 5ª loja via Turbine seu Plano'
    ]
  },
  {
    id: 'enterprise',
    name: 'Enterprise / Rede',
    original_price_cents: 19990,
    price_cents: 12990,
    icon: '/badges/badge-crown.jpg',
    period: 'mensal (6+ barbearias)',
    color_theme: 'matte-black',
    fx_style: 'pulse',
    max_shops: 40,
    max_barbers: 240,
    barbers_per_shop_fixed: 5,
    max_clients: 999999,
    max_daily_bookings: 9999,
    max_advance_days: 365,
    max_partners: 4,
    max_submanagers_local: 40,
    max_submanagers_general: 2,
    whatsapp_numbers: 12,
    monthly_cash_limit_cents: 999999999,
    online_pix_enabled: true,
    online_card_gateway_enabled: true,
    badge: '6+ barbearias',
    modular: true,
    features: [
      '6+ barbearias sob 1 conta central · cota fixa + extras realocáveis',
      'Pix Direto + Cartão Online por unidade (sem intermediação de valores)',
      '4 sócios / sócio-gerentes · Subgerentes Locais + 2 Gerais inclusos',
      '2+ WhatsApps/unidade · alertas Sede ↔ Filiais + Escala Rede modular'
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
  const paidUntilMs = Date.parse(rec.plan_paid_until || '') || 0;
  const cancelAtPeriodEnd = Number(rec.cancel_at_period_end || 0) === 1;
  const paidPeriodActive = rec.plan && rec.plan !== 'free' && paidUntilMs > 0 && nowMs < paidUntilMs;
  const paidPeriodExpired = rec.plan && rec.plan !== 'free' && cancelAtPeriodEnd && paidUntilMs > 0 && nowMs >= paidUntilMs;
  const paidDaysLeft = paidPeriodActive ? Math.max(1, Math.ceil((paidUntilMs - nowMs) / DAY_MS)) : 0;

  const trialActive = rec.plan === 'free' && nowMs < trialEndsMs;
  const trialDaysLeft = trialActive ? Math.max(1, Math.ceil((trialEndsMs - nowMs) / DAY_MS)) : 0;

  let effectivePlan = paidPeriodExpired ? 'free' : (trialActive ? 'trial' : rec.plan || 'free');
  let status = 'ok';
  let notice = '';
  if (cancelAtPeriodEnd && paidPeriodActive) {
    notice = `Recorrência cancelada: seu plano ${rec.plan.toUpperCase()} continua 100% ativo por mais ${paidDaysLeft} dia(s) até ${new Date(paidUntilMs).toLocaleDateString('pt-BR')} (sem nova cobrança).`;
  }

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
    cancel_at_period_end: cancelAtPeriodEnd,
    plan_paid_until: rec.plan_paid_until || null,
    paid_days_left: paidDaysLeft,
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
  BOOSTER_PACKAGES,
  getSeasonalPromoLabel,
  calculateModularEnterprisePrice,
  isChristmasSeason,
  signLicenseRecord,
  evaluateLicense,
  checkRemoteUpdate,
  getUpdateCache: () => updateCache
};
