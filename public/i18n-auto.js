'use strict';
(function () {
  const rawLang = (localStorage.getItem('ub_lang') || navigator.language || 'pt-BR').trim();
  const normLang = (s) => {
    const l = String(s || '').toLowerCase();
    if (l.startsWith('fr')) return 'fr';
    if (l.startsWith('es')) return 'es';
    if (l.startsWith('en')) return 'en';
    return 'pt';
  };
  let baseLang = normLang(rawLang);
  const localeMap = { pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR' };
  let locale = localeMap[baseLang] || 'pt-BR';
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
    pt: {
      welcome: 'Bem-vindo ao UltraBarber',
      subWelcome: '15 dias grátis completos · Comanda rápida, Portal QR do Barbeiro, Pix e Estoque.',
      btnLogin: 'Entrar',
      btnCreate: '✨ Criar Conta',
      btnRecover: 'Esqueci minha senha / Recuperar acesso',
      orContinue: 'ou acesse / crie sua conta',
      tabServices: '✂ Serviços & Agenda',
      tabAgenda: '📅 Agenda',
      tabClients: '👥 Clientes',
      tabCash: '💵 Caixa & Comissões',
      tabTeam: '📋 Cadastros',
      tabStock: '📦 Estoque',
      tabConfig: '⚙ Planos & Config',
      tabGestao: '🏛 Gestão ▾',
      btnSupport: 'Apoiar',
      btnRate: 'Avaliar',
      btnLogout: 'Sair',
      dlgOk: 'OK',
      dlgCancel: 'Cancelar',
      dlgConfirm: 'Confirmar'
    },
    en: {
      welcome: 'Welcome to UltraBarber',
      subWelcome: '15 full free days · Fast POS, Barber QR Portal, Payments & Inventory.',
      btnLogin: 'Sign In',
      btnCreate: '✨ Create Account',
      btnRecover: 'Forgot password / Recover access',
      orContinue: 'or sign in / create account',
      tabServices: '✂ Services & Schedule',
      tabAgenda: '📅 Schedule',
      tabClients: '👥 Clients',
      tabCash: '💵 Cash & Commissions',
      tabTeam: '📋 Directory',
      tabStock: '📦 Inventory',
      tabConfig: '⚙ Plans & Config',
      tabGestao: '🏛 Management ▾',
      btnSupport: 'Support',
      btnRate: 'Rate',
      btnLogout: 'Sign Out',
      dlgOk: 'OK',
      dlgCancel: 'Cancel',
      dlgConfirm: 'Confirm'
    },
    es: {
      welcome: 'Bienvenido a UltraBarber',
      subWelcome: '15 días gratis completos · Comanda rápida, Portal QR del Barbero, Pagos e Inventario.',
      btnLogin: 'Entrar',
      btnCreate: '✨ Crear Cuenta',
      btnRecover: 'Olvidé mi contraseña / Recuperar acceso',
      orContinue: 'o accede / crea tu cuenta',
      tabServices: '✂ Servicios y Agenda',
      tabAgenda: '📅 Agenda',
      tabClients: '👥 Clientes',
      tabCash: '💵 Caja y Comisiones',
      tabTeam: '📋 Registros',
      tabStock: '📦 Inventario',
      tabConfig: '⚙ Planes y Config',
      tabGestao: '🏛 Gestión ▾',
      btnSupport: 'Apoyar',
      btnRate: 'Valorar',
      btnLogout: 'Salir',
      dlgOk: 'Aceptar',
      dlgCancel: 'Cancelar',
      dlgConfirm: 'Confirmar'
    },
    fr: {
      welcome: 'Bienvenue sur UltraBarber',
      subWelcome: '15 jours gratuits complets · Caisse rapide, Portail QR Barbier, Paiements et Stock.',
      btnLogin: 'Connexion',
      btnCreate: '✨ Créer un Compte',
      btnRecover: 'Mot de passe oublié / Récupérer l’accès',
      orContinue: 'ou connectez-vous / créez un compte',
      tabServices: '✂ Services & Agenda',
      tabAgenda: '📅 Agenda',
      tabClients: '👥 Clients',
      tabCash: '💵 Caisse & Commissions',
      tabTeam: '📋 Répertoire',
      tabStock: '📦 Stock',
      tabConfig: '⚙ Offres & Config',
      tabGestao: '🏛 Gestion ▾',
      btnSupport: 'Soutenir',
      btnRate: 'Évaluer',
      btnLogout: 'Déconnexion',
      dlgOk: 'OK',
      dlgCancel: 'Annuler',
      dlgConfirm: 'Confirmer'
    }
  };

  function applyLangToDom(langKey) {
    baseLang = DICT[langKey] ? langKey : 'pt';
    locale = localeMap[baseLang] || 'pt-BR';
    window.UBLocale.lang = baseLang;
    window.UBLocale.locale = locale;
    document.documentElement.lang = locale;
    const t = DICT[baseLang];
    const setTxt = (sel, txt) => { const el = document.querySelector(sel); if (el) el.textContent = txt; };
    setTxt('#authView h2', t.welcome);
    setTxt('#authView .card > div .muted', t.subWelcome);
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
    setTxt('#btnTabGestao', t.tabGestao);
    setTxt('#btnSupport', t.btnSupport);
    setTxt('#btnRate', t.btnRate);
    setTxt('#btnLogout', t.btnLogout);
    const sel = document.getElementById('langSelect');
    if (sel && sel.value !== baseLang) sel.value = baseLang;
  }

  window.UBLocale = {
    lang: baseLang,
    locale,
    currency,
    timeZone,
    setLanguage(nextLang) {
      const k = normLang(nextLang);
      localStorage.setItem('ub_lang', localeMap[k] || 'pt-BR');
      applyLangToDom(k);
    },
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

  // Accessible in-app dialog helper (NXS-STD-03: replaces blocking window.alert / confirm / prompt & masks PIN/passwords!)
  function openCustomDialog({ mode, message, defaultValue = '', inputType = 'text' }) {
    return new Promise((resolve) => {
      const t = DICT[baseLang] || DICT.pt;
      let host = document.getElementById('ubCustomDialogBackdrop');
      if (host) host.remove();
      host = document.createElement('div');
      host.id = 'ubCustomDialogBackdrop';
      host.className = 'ub-custom-dlg-backdrop';
      host.setAttribute('role', 'dialog');
      host.setAttribute('aria-modal', 'true');

      const box = document.createElement('div');
      box.className = 'ub-custom-dlg-box';

      const msgEl = document.createElement('div');
      msgEl.className = 'ub-custom-dlg-msg';
      msgEl.textContent = String(message || '');
      box.appendChild(msgEl);

      let inp = null;
      if (mode === 'prompt') {
        inp = document.createElement('input');
        inp.className = 'ub-custom-dlg-input';
        inp.type = inputType;
        inp.value = String(defaultValue || '');
        inp.autocomplete = inputType === 'password' ? 'current-password' : 'off';
        box.appendChild(inp);
      }

      const actions = document.createElement('div');
      actions.className = 'ub-custom-dlg-actions';

      const finish = (val) => {
        document.removeEventListener('keydown', onKey);
        host.remove();
        resolve(val);
      };

      const onKey = (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          finish(mode === 'prompt' ? null : (mode === 'confirm' ? false : undefined));
        } else if (ev.key === 'Enter' && (mode !== 'prompt' || document.activeElement === inp)) {
          ev.preventDefault();
          finish(mode === 'prompt' ? (inp ? inp.value : '') : (mode === 'confirm' ? true : undefined));
        }
      };
      document.addEventListener('keydown', onKey);

      if (mode === 'confirm' || mode === 'prompt') {
        const btnCancel = document.createElement('button');
        btnCancel.type = 'button';
        btnCancel.className = 'btn btn-sm ub-custom-dlg-cancel';
        btnCancel.textContent = t.dlgCancel;
        btnCancel.addEventListener('click', () => finish(mode === 'prompt' ? null : false));
        actions.appendChild(btnCancel);
      }

      const btnOk = document.createElement('button');
      btnOk.type = 'button';
      btnOk.className = 'btn btn-sm btn-primary ub-custom-dlg-ok';
      btnOk.textContent = mode === 'confirm' ? t.dlgConfirm : t.dlgOk;
      btnOk.addEventListener('click', () => finish(mode === 'prompt' ? (inp ? inp.value : '') : (mode === 'confirm' ? true : undefined)));
      actions.appendChild(btnOk);

      box.appendChild(actions);
      host.appendChild(box);
      document.body.appendChild(host);
      setTimeout(() => { (inp || btnOk).focus(); }, 20);
    });
  }

  window.ubDialog = {
    alert: (message) => openCustomDialog({ mode: 'alert', message }),
    confirm: (message) => openCustomDialog({ mode: 'confirm', message }),
    prompt: (message, defaultValue = '', opts = {}) => {
      const low = String(message || '').toLowerCase();
      const isSecret = opts.secret || /senha|pin|código secreto|password/.test(low);
      return openCustomDialog({ mode: 'prompt', message, defaultValue, inputType: isSecret ? 'password' : 'text' });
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

  document.addEventListener('DOMContentLoaded', () => {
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

    // Inject accessible language selector (#langSelect) into topbar-actions if present
    const topActions = document.querySelector('.topbar-actions');
    if (topActions && !document.getElementById('langSelect')) {
      const sel = document.createElement('select');
      sel.id = 'langSelect';
      sel.className = 'ub-lang-select';
      sel.setAttribute('aria-label', 'Idioma / Language');
      [
        ['pt', '🇧🇷 PT'],
        ['en', '🇺🇸 EN'],
        ['es', '🇪🇸 ES'],
        ['fr', '🇫🇷 FR']
      ].forEach(([val, label]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        sel.appendChild(opt);
      });
      sel.value = baseLang;
      sel.addEventListener('change', () => window.UBLocale.setLanguage(sel.value));
      topActions.insertBefore(sel, topActions.firstChild);
    }

    applyLangToDom(baseLang);

    // Real-time Geo-Currency lock (Fixed bug: use timeZone instead of undefined tz!)
    fetch('/api/geo/billing-status', {
      cache: 'no-store',
      headers: { 'X-Client-TZ': timeZone, 'X-Client-Locale': locale }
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
          bar.className = 'ub-vpn-warning-bar';
          bar.textContent = '⚠️ ' + (geo.warning_message || 'Você está usando VPN, isso não é permitido. Volte ao uso normal da rede para continuar utilizando o aplicativo de forma plena.');
          document.body.prepend(bar);
        }
      })
      .catch(() => {});
  });
})();
