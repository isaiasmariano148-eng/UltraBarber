'use strict';
(function () {
  const rawLang = (localStorage.getItem('ub_lang') || navigator.language || 'pt-BR').trim();
  const baseLang = rawLang.toLowerCase().startsWith('es') ? 'es' : (rawLang.toLowerCase().startsWith('en') ? 'en' : 'pt');
  const locale = rawLang || (baseLang === 'en' ? 'en-US' : (baseLang === 'es' ? 'es-ES' : 'pt-BR'));
  let timeZone = 'America/Sao_Paulo';
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || timeZone; } catch {}

  const currencyByLocale = (loc) => {
    const u = String(loc || '').toUpperCase();
    if (u.includes('BR')) return 'BRL';
    if (u.includes('GB') || u.includes('UK')) return 'GBP';
    if (u.includes('MX')) return 'MXN';
    if (u.includes('AR')) return 'ARS';
    if (u.includes('CL')) return 'CLP';
    if (u.includes('CO')) return 'COP';
    if (u.includes('PT') || u.includes('ES') || u.includes('FR') || u.includes('DE') || u.includes('IT')) return 'EUR';
    if (u.startsWith('EN')) return 'USD';
    return 'BRL';
  };
  const currency = localStorage.getItem('ub_currency') || currencyByLocale(locale);

  const DICT = {
    en: {
      welcome: 'Welcome to UltraBarber',
      subWelcome: '15 full free days · Fast POS, Barber QR Portal, Payments & Inventory.',
      btnLogin: 'Sign In',
      btnCreate: '✨ Create Account',
      btnRecover: 'Forgot password / Recover access',
      orContinue: 'or sign in / create account',
      tabServices: '✂ Services',
      tabAgenda: '📅 Schedule',
      tabClients: '👥 Clients & Loyalty',
      tabCash: '💵 Cash & Commissions',
      tabTeam: '✂ Barbers & Services',
      tabStock: '📦 Inventory',
      tabConfig: '⚙ Plans & Config',
      todayAppts: "Today's Appointments",
      todayCash: "Today's Cash (Inflow)"
    },
    es: {
      welcome: 'Bienvenido a UltraBarber',
      subWelcome: '15 días gratis completos · Comanda rápida, Portal QR del Barbero, Pagos e Inventario.',
      btnLogin: 'Entrar',
      btnCreate: '✨ Crear Cuenta',
      btnRecover: 'Olvidé mi contraseña / Recuperar acceso',
      orContinue: 'o accede / crea tu cuenta',
      tabServices: '✂ Servicios',
      tabAgenda: '📅 Agenda',
      tabClients: '👥 Clientes y Fidelidad',
      tabCash: '💵 Caja y Comisiones',
      tabTeam: '✂ Barberos y Servicios',
      tabStock: '📦 Inventario',
      tabConfig: '⚙ Planes y Config',
      todayAppts: 'Citas de Hoy',
      todayCash: 'Caja de Hoy (Entradas)'
    }
  };

  window.UBLocale = {
    lang: baseLang,
    locale,
    currency,
    timeZone,
    fmtMoney(cents) {
      try {
        return (Number(cents || 0) / 100).toLocaleString(locale, { style: 'currency', currency });
      } catch {
        return (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      }
    },
    fmtDate(isoDate) {
      if (!isoDate) return '';
      try {
        const d = new Date(`${String(isoDate).slice(0, 10)}T12:00:00`);
        return new Intl.DateTimeFormat(locale, { dateStyle: 'short' }).format(d);
      } catch { return String(isoDate); }
    }
  };

  // Auto-attach IANA Timezone & Locale headers to all same-origin fetch() API calls
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init = {}) {
    try {
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      if (urlStr.startsWith('/') || urlStr.startsWith(window.location.origin)) {
        const headers = new Headers(init.headers || {});
        if (!headers.has('X-Client-TZ')) headers.set('X-Client-TZ', timeZone);
        if (!headers.has('X-Client-Locale')) headers.set('X-Client-Locale', locale);
        init = { ...init, headers };
      }
    } catch {}
    return origFetch(input, init);
  };

  // Apply automatic UI translations & seasonal app icon (Dec 15-25 Xmas, Jan 1-10 New Year, else Normal)
  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.lang = locale;
    try {
      const nd = new Date();
      const mm = nd.getMonth() + 1;
      const dd = nd.getDate();
      const seasonalIcon = (mm === 12 && dd >= 15 && dd <= 25)
        ? '/icon-192-xmas.png'
        : ((mm === 1 && dd >= 1 && dd <= 10) ? '/icon-192-ny.png' : '/icon-192.png');
      document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach((lnk) => {
        lnk.setAttribute('href', seasonalIcon);
      });
      document.querySelectorAll('img[src^="/icon-192.png"]').forEach((img) => {
        img.setAttribute('src', seasonalIcon);
      });
    } catch {}
    const t = DICT[baseLang];
    if (!t) return;
    const setTxt = (sel, txt) => { const el = document.querySelector(sel); if (el) el.textContent = txt; };
    setTxt('#authView h2', t.welcome);
    setTxt('#authView .muted', t.subWelcome);
    setTxt('#loginForm button[type="submit"]', t.btnLogin);
    setTxt('#btnOpenCreateAccount', t.btnCreate);
    setTxt('#btnOpenRecover', t.btnRecover);
    setTxt('.sso-divider span', t.orContinue);
    setTxt('.tabs [data-tab="comanda"]', t.tabServices);
    setTxt('.tabs [data-tab="agenda"]', t.tabAgenda);
    setTxt('.tabs [data-tab="clientes"]', t.tabClients);
    setTxt('.tabs [data-tab="caixa"]', t.tabCash);
    setTxt('.tabs [data-tab="equipe"]', t.tabTeam);
    setTxt('.tabs [data-tab="estoque"]', t.tabStock);
    setTxt('.tabs [data-tab="config"]', t.tabConfig);
    // Real-time Geo-Currency lock (independent of UI language!) + Anti-VPN warning banner
    fetch('/api/geo/billing-status', {
      cache: 'no-store',
      headers: { 'X-Client-TZ': tz, 'X-Client-Locale': locale }
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((geo) => {
        if (!geo) return;
        window.UB_GEO_BILLING = {
          country: geo.country || 'BR',
          currency: geo.currency || 'BRL',
          vpn_suspected: Boolean(geo.vpn_suspected)
        };
        if (geo.vpn_suspected && !document.getElementById('ubVpnWarningBar')) {
          const bar = document.createElement('div');
          bar.id = 'ubVpnWarningBar';
          bar.setAttribute('role', 'alert');
          bar.style.cssText = 'position:sticky;top:0;z-index:9999;background:#7f1d1d;color:#fecaca;border-bottom:2px solid #ef4444;padding:10px 14px;text-align:center;font-size:0.84rem;font-weight:700;';
          bar.textContent = '⚠️ ' + (geo.warning_message || 'Você está usando VPN, isso não é permitido. Volte ao uso normal da rede para continuar utilizando o aplicativo de forma plena.');
          document.body.prepend(bar);
        }
      })
      .catch(() => {});
  });
})();
