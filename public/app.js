'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmtMoney = (cents) => window.UBMundo.dinheiro(cents);

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = String(msg);
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
  }

  // V7.10.0: Offline-First Salon Authority Policy
  // - External clients (/agendar) CANNOT book offline (shown phone + WhatsApp button).
  // - Salon (Sede & Filiais) CAN book, finish services, run cash in/out/closing & edit clients offline!
  // - On reconnect: Sync-First barrier flushes offline queue BEFORE unlocking new writes; chronological order with Sede final authority on rare same-record conflict.
  const OFFLINE_BLOCKED_BOOKING_RE = /^\/api\/public\/book(\?|$)/i;
  const OFFLINE_QUEUEABLE_WRITE_RE = /^\/api\/(appointments|cash|payouts|clients|sales|blocks)/i;
  let _ubSyncBarrierActive = false;

  function _localTimeHHMM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function enqueueOfflineMutationV79(url, opts) {
    const q = JSON.parse(localStorage.getItem('ub_offline_queue') || '[]');
    let parsedBody = {};
    try { parsedBody = typeof opts.body === 'string' ? JSON.parse(opts.body) : (opts.body || {}); } catch {}
    const recordedAt = new Date().toISOString();
    const localTime = _localTimeHHMM();
    const idemKey = `ub_off_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const isBranchView = Boolean(state?.activeBranchId || document.body.classList.contains('is-branch-mode'));
    const originScope = isBranchView ? 'filial' : 'sede';
    if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
      parsedBody.offline_meta = {
        recorded_at: recordedAt,
        recorded_local_time: localTime,
        idempotency_key: idemKey,
        origin_scope: originScope,
        conflict_rule: 'chronological_then_sede_final',
        delay_notice: `Registrado offline (${originScope}) às ${localTime}; sincronizado após reconexão.`
      };
    }
    q.push({
      id: idemKey,
      path: url,
      method: (opts.method || 'POST').toUpperCase(),
      body: parsedBody,
      recorded_at: recordedAt,
      recorded_local_time: localTime,
      origin_scope: originScope
    });
    // Sort queue: chronological order, with Sede final validation on identical timestamps
    q.sort((a, b) => String(a.recorded_at || '').localeCompare(String(b.recorded_at || '')) || (a.origin_scope === 'sede' ? 1 : -1));
    localStorage.setItem('ub_offline_queue', JSON.stringify(q));
    // Optimistically reflect new salon booking / completion / cash / client edit in local UI state immediately while offline
    if (/^\/api\/appointments(\?|$)/i.test(url) && (opts.method || 'POST').toUpperCase() === 'POST' && Array.isArray(state?.appointments)) {
      const optAppt = {
        id: `offline_${Date.now()}`,
        barber_id: Number(parsedBody.barber_id || 0),
        service_id: Number(parsedBody.service_id || 0),
        client_name: parsedBody.client_label || parsedBody.client_name || 'Cliente Balcão (Offline)',
        scheduled_at: parsedBody.scheduled_at || recordedAt,
        status: 'scheduled',
        notes: `${parsedBody.notes || ''} [⏳ Offline ${localTime}]`.trim(),
        _offline_pending: true
      };
      state.appointments.push(optAppt);
      if (Array.isArray(state.allAppointments)) state.allAppointments.push(optAppt);
    } else if (/^\/api\/appointments\/([^/]+)\/(complete|finish|mark-done)/i.test(url) && Array.isArray(state?.appointments)) {
      const mId = url.match(/^\/api\/appointments\/([^/]+)\//i)?.[1];
      state.appointments.forEach((a) => {
        if (String(a.id) === String(mId)) { a.status = 'completed'; a._offline_pending = true; }
      });
    } else if (/^\/api\/cash(\?|$)/i.test(url) && (opts.method || 'POST').toUpperCase() === 'POST' && Array.isArray(state?.cash)) {
      state.cash.unshift({
        id: `offline_cash_${Date.now()}`,
        type: parsedBody.type || 'in',
        amount_cents: Number(parsedBody.amount_cents || 0),
        description: `${parsedBody.description || 'Movimentação Caixa'} [⏳ Offline ${localTime}]`,
        created_at: recordedAt,
        _offline_pending: true
      });
    }
    updateOfflineBannerV79();
    showToast(`⏳ Salvo localmente às ${localTime} (${originScope.toUpperCase()}) — será sincronizado automaticamente ao reconectar (pendentes: ${q.length}).`);
    return { ok: true, offline_queued: true, recorded_at: recordedAt, recorded_local_time: localTime, origin_scope: originScope, idempotency_key: idemKey };
  }

  function updateOfflineBannerV79() {
    let banner = $('ubOfflinePolicyBanner');
    const isOff = typeof navigator !== 'undefined' && navigator.onLine === false;
    let pendingCount = 0;
    try { pendingCount = JSON.parse(localStorage.getItem('ub_offline_queue') || '[]').length; } catch {}
    if (!isOff && pendingCount === 0 && !_ubSyncBarrierActive) {
      if (banner) banner.classList.add('hidden');
      document.body.classList.remove('ub-is-offline');
      return;
    }
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'ubOfflinePolicyBanner';
      banner.setAttribute('role', 'status');
      banner.style.cssText = 'position:sticky;top:0;z-index:9400;padding:8px 14px;font-size:0.82rem;font-weight:700;text-align:center;background:linear-gradient(90deg,#78350f,#92400e);color:#fef3c7;border-bottom:1px solid #f59e0b;';
      document.body.prepend(banner);
    }
    banner.classList.remove('hidden');
    if (isOff) {
      document.body.classList.add('ub-is-offline');
      banner.textContent = `📡 Modo Offline (Barbearia ativa) — Agenda externa pausada para clientes; você pode marcar no balcão, finalizar serviços, usar Caixa e Clientes normalmente (${pendingCount} pendente(s) para sincronizar).`;
    } else if (_ubSyncBarrierActive || pendingCount > 0) {
      document.body.classList.remove('ub-is-offline');
      banner.textContent = `🔄 Conexão restabelecida — sincronizando ${pendingCount} operação(ões) offline com Sede/Filiais (aguarde alguns instantes antes de novas edições)...`;
    }
  }

  async function api(url, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    const isWrite = method !== 'GET' && method !== 'HEAD';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    if (_ubSyncBarrierActive && isWrite && !opts._bypassSyncBarrier) {
      const waitMsg = '🔄 Sincronizando alterações offline com a Sede/Filiais... aguarde 2 segundos e tente novamente.';
      showToast(waitMsg);
      throw new Error(waitMsg);
    }

    if (isOffline && isWrite) {
      if (OFFLINE_BLOCKED_BOOKING_RE.test(url)) {
        const msg = '📡 Offline — aguarde a conexão e tente daqui a alguns instantes.';
        showToast(msg);
        throw new Error(msg);
      }
      if (OFFLINE_QUEUEABLE_WRITE_RE.test(url)) {
        return enqueueOfflineMutationV79(url, opts);
      }
    }

    try {
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        ...opts
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || `Erro HTTP ${res.status}`), { data });
      return data;
    } catch (err) {
      const isNetErr = err && (err.name === 'TypeError' || /failed to fetch|network/i.test(String(err.message || '')));
      if (isNetErr && isWrite) {
        if (OFFLINE_BLOCKED_BOOKING_RE.test(url)) {
          const msg = '📡 Offline — aguarde a conexão e tente daqui a alguns instantes.';
          showToast(msg);
          throw new Error(msg);
        }
        if (OFFLINE_QUEUEABLE_WRITE_RE.test(url)) {
          return enqueueOfflineMutationV79(url, opts);
        }
      }
      throw err;
    }
  }

  const state = {
    user: null,
    settings: null,
    license: null,
    update: null,
    barbers: [],
    services: [],
    clients: [],
    appointments: [],
    blocks: [],
    sales: [],
    cash: [],
    payouts: [],
    stock: [],
    plans: [],
    cart: [],
    rating: 5,
    pendingLogoData: undefined,
    deferredInstallPrompt: null
  };

  // --- 5 Curated Themes ---
  const VALID_THEMES = ['barber-gold', 'esmeralda-fosca', 'noite-nexus', 'mogno-classico', 'daylight'];
  function applyTheme(theme) {
    const t = VALID_THEMES.includes(theme) ? theme : 'barber-gold';
    document.body.setAttribute('data-theme', t);
    localStorage.setItem('ub_theme', t);
    $('themeSelect').value = t;
  }
  applyTheme(localStorage.getItem('ub_theme') || 'barber-gold');
  $('themeSelect').addEventListener('change', () => {
    applyTheme($('themeSelect').value);
    if (state.user) {
      api('/api/settings', { method: 'PUT', body: JSON.stringify({ theme: $('themeSelect').value }) }).catch(() => {});
    }
  });

  // --- PWA Install & SW ---
  // The first install of the service worker is not an update, so it must not reload the page.
  const ubHadServiceWorker = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
  // An update never interrupts someone: it waits for 30 quiet seconds with no window open and no field in use.
  let ubLastActivity = 0;
  ['input', 'pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { ubLastActivity = Date.now(); }, { capture: true, passive: true }));
  function ubReloadWhenIdle() {
    const el = document.activeElement;
    const busy = Date.now() - ubLastActivity < 30000
      || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      || [...document.querySelectorAll('.modal-backdrop')].some((m) => m.getClientRects().length > 0);
    if (busy && document.visibilityState === 'visible') setTimeout(ubReloadWhenIdle, 3000);
    else window.location.reload();
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btnInstallPwa').classList.remove('hidden');
  });
  $('btnInstallPwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('btnInstallPwa').classList.add('hidden');
  });

  // --- Modals ---
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }
  document.addEventListener('click', (e) => {
    const closeTarget = e.target.closest('[data-close]');
    if (closeTarget) closeModal(closeTarget.getAttribute('data-close'));
    if (e.target.classList.contains('modal-backdrop')) e.target.classList.add('hidden');
  });
  $('btnPrintDetail').addEventListener('click', () => {
    const title = $('detailModalTitle')?.textContent || 'Documento UltraBarber';
    const clone = $('detailModalBody')?.cloneNode(true);
    if (clone) {
      clone.querySelectorAll('.no-print, .stmt-filter-bar, .print-doc-header, .print-watermark-bg').forEach((el) => el.remove());
      if (typeof printBrandedDocumentV3210 === 'function') {
        printBrandedDocumentV3210(title, state.user?.shop_name || 'Barbearia', clone.innerHTML);
        return;
      }
    }
    window.print();
  });

  $('btnSupport').addEventListener('click', () => {
    openModal('modalSupport');
    generateSupportPix(Math.round(Number($('supportAmount').value || 25) * 100), 'APOIO');
  });
  $('btnRate').addEventListener('click', () => openModal('modalRate'));
  $('btnTour').addEventListener('click', () => openModal('modalTour'));

  async function generateSupportPix(amountCents, label = 'APOIO') {
    try {
      const data = await api('/api/pix/support', { method: 'POST', body: JSON.stringify({ amount_cents: amountCents, label }) });
      $('supRecipient').textContent = data.recipient;
      $('supQrSvg').innerHTML = data.qr_svg || '';
      $('supBrCode').textContent = data.br_code;
      $('supportPixResult').classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    }
  }
  document.querySelectorAll('[data-pix-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cents = Number(btn.getAttribute('data-pix-preset') || 0);
      $('supportAmount').value = (cents / 100).toFixed(2);
      generateSupportPix(cents, cents === 0 ? 'LIVRE' : `APOIO${Math.round(cents / 100)}`);
    });
  });
  $('btnGenSupportPix').addEventListener('click', () => {
    const intReais = parseInt(String($('supportAmount')?.value || '').replace(/\D/g, ''), 10) || 0;
    if (intReais < 1) {
      showToast('Digite um valor inteiro a partir de R$ 1 para apoiar o UltraBarber.', true);
      return;
    }
    if ($('supportAmount')) $('supportAmount').value = String(intReais);
    generateSupportPix(intReais * 100, 'APOIO');
  });
  $('btnCopySupportPix').addEventListener('click', async () => {
    const code = $('supBrCode').textContent;
    if (code) try { await navigator.clipboard.writeText(code); showToast('Pix Copia e Cola copiado!'); } catch {}
  });

  // Rating
  $('starsBox').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-star]');
    if (!btn) return;
    state.rating = Number(btn.getAttribute('data-star'));
    $('starsBox').querySelectorAll('.star-btn').forEach((b) => b.classList.toggle('on', Number(b.getAttribute('data-star')) <= state.rating));
  });
  $('rateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/feedback', { method: 'POST', body: JSON.stringify({ rating: state.rating, positives: $('ratePos').value, negatives: $('rateNeg').value }) });
      $('ratePos').value = '';
      $('rateNeg').value = '';
      closeModal('modalRate');
      showToast('Obrigado pela avaliação!');
    } catch (err) { showToast(err.message); }
  });

  // --- Auth (Unified Login + Create Account + Secure Recovery) ---
  // The two tabs follow whichever form is on screen, however it was opened.
  const syncAuthTabs = () => {
    const creating = !$('registerForm')?.classList.contains('hidden');
    $('btnOpenCreateAccount')?.classList.toggle('btn-primary', creating);
    $('tabHaveAccount')?.classList.toggle('btn-primary', !creating);
    $('btnOpenCreateAccount')?.setAttribute('aria-selected', String(creating));
    $('tabHaveAccount')?.setAttribute('aria-selected', String(!creating));
    $('authChoice')?.classList.toggle('hidden', !$('registerSuccessBox')?.classList.contains('hidden'));
  };
  ['registerForm', 'registerSuccessBox'].forEach((id) => { if ($(id)) new MutationObserver(syncAuthTabs).observe($(id), { attributes: true, attributeFilter: ['class'] }); });
  $('tabHaveAccount')?.addEventListener('click', () => {
    $('registerForm')?.classList.add('hidden');
    $('recoverForm')?.classList.add('hidden');
    $('loginForm')?.classList.remove('hidden');
  });
  $('btnOpenCreateAccount')?.addEventListener('click', () => {
    $('loginForm')?.classList.add('hidden');
    $('recoverForm')?.classList.add('hidden');
    $('registerForm')?.classList.remove('hidden');
  });
  $('btnBackToLoginFromReg')?.addEventListener('click', () => {
    $('registerForm')?.classList.add('hidden');
    $('recoverForm')?.classList.add('hidden');
    $('loginForm')?.classList.remove('hidden');
  });
  if (new URLSearchParams(window.location.search).get('criar') === '1') setTimeout(() => $('btnOpenCreateAccount')?.click(), 0);
  if (new URLSearchParams(window.location.search).get('verified') === '1') {
    $('loginVerifiedBanner')?.classList.remove('hidden');
  }
  // Code step: the screen waits for the code that went to the e-mail. The password stays only in this page's memory.
  const codeStep = { email: '', password: '', until: 0, resendAt: 0, tick: 0 };
  const setText = (id, text) => { const el = $(id); if (el) { el.textContent = text || ''; el.classList.toggle('hidden', !text); } };
  const showAuthForm = (id) => ['loginForm', 'registerForm', 'recoverForm', 'registerSuccessBox', 'lostEmailForm', 'googleCodeForm'].forEach((f) => $(f)?.classList.toggle('hidden', f !== id));
  const mmss = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  const paintCodeStep = () => {
    if ($('registerSuccessBox')?.classList.contains('hidden')) { clearInterval(codeStep.tick); return; }
    const left = codeStep.until - Date.now();
    const wait = codeStep.resendAt - Date.now();
    $('codeTimer').textContent = left > 0 ? `O código vale por mais ${mmss(left)}` : 'O código venceu. Peça outro abaixo.';
    $('btnConfirmRegEmailCode').disabled = left <= 0;
    $('btnResendVerifyFromReg').disabled = wait > 0;
    $('btnResendVerifyFromReg').textContent = wait > 0 ? `Não chegou? Reenviar em ${mmss(wait)}` : 'Não chegou? Reenviar código';
  };
  const openCodeStep = (email, password, waitSeconds = 60) => {
    Object.assign(codeStep, { email, password, until: Date.now() + 15 * 60 * 1000 - Math.max(0, 60 - waitSeconds) * 1000, resendAt: Date.now() + waitSeconds * 1000 });
    $('codeEmail').textContent = email;
    $('regVerifyCodeInput').value = '';
    setText('regVerifyCodeErr', ''); setText('codeNotice', '');
    showAuthForm('registerSuccessBox');
    clearInterval(codeStep.tick);
    codeStep.tick = setInterval(paintCodeStep, 1000);
    paintCodeStep();
    $('regVerifyCodeInput').focus();
  };
  const enterApp = async (isNew) => {
    window.dispatchEvent(new CustomEvent('ub:authenticated'));
    await boot();
    if (isNew && typeof window.ubOpenProfileModal === 'function') window.ubOpenProfileModal(true);
  };
  const resendCode = async () => {
    setText('regVerifyCodeErr', '');
    $('btnResendVerifyFromReg').disabled = true;
    try {
      const r = await api('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: codeStep.email }) });
      codeStep.until = Date.now() + 15 * 60 * 1000;
      codeStep.resendAt = Date.now() + (r.wait_seconds || 60) * 1000;
      setText('codeNotice', 'Código enviado de novo. Use o do e-mail mais recente.');
    } catch (err) {
      if (err.data?.wait_seconds) codeStep.resendAt = Date.now() + err.data.wait_seconds * 1000;
      setText('codeNotice', ''); setText('regVerifyCodeErr', err.message);
    }
    paintCodeStep();
  };
  $('btnResendVerifyFromReg')?.addEventListener('click', resendCode);
  $('btnBackToLoginAfterReg')?.addEventListener('click', () => { codeStep.password = ''; showAuthForm('registerForm'); $('regEmail')?.focus(); });
  const confirmCode = async () => {
    const btn = $('btnConfirmRegEmailCode');
    const code = $('regVerifyCodeInput').value.replace(/\D/g, '');
    if (btn.disabled) return;
    setText('regVerifyCodeErr', ''); setText('codeNotice', '');
    if (code.length < 4) { setText('regVerifyCodeErr', 'Digite o código que chegou no seu e-mail.'); return; }
    btn.disabled = true; btn.textContent = 'Conferindo...';
    try {
      await api('/api/auth/verify-email-code', { method: 'POST', body: JSON.stringify({ email: codeStep.email, code, password: codeStep.password }) });
      codeStep.password = '';
      clearInterval(codeStep.tick);
      showAuthForm('loginForm');
      await enterApp(true);
      showToast('E-mail confirmado! Agora complete os dados da barbearia.');
    } catch (err) {
      if (err.data?.expired) codeStep.until = 0;
      setText('regVerifyCodeErr', err.message);
    } finally { btn.textContent = 'Confirmar e abrir o aplicativo'; btn.disabled = false; paintCodeStep(); }
  };
  $('registerSuccessBox')?.addEventListener('submit', (e) => { e.preventDefault(); confirmCode(); });
  $('regVerifyCodeInput')?.addEventListener('input', () => { if ($('regVerifyCodeInput').value.replace(/\D/g, '').length === 6) confirmCode(); });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setText('loginErrorBox', '');
    const email = $('loginEmail').value.trim();
    const password = $('loginPassword').value;
    const submit = $('loginForm').querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const res = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password, access_code: $('loginAccessCode').value.trim().toUpperCase() }) });
      if (res && res.redirect) { window.location.href = res.redirect; return; }
      $('loginPassword').value = ''; $('loginAccessCode').value = '';
      $('btnSendAccessCode').classList.add('hidden');
      $('loginCodeLabel').textContent = 'Trabalho na barbearia e tenho um código';
      $('loginCodeBox').open = false;
      await enterApp(false);
      showToast('Bem-vindo de volta!');
    } catch (err) {
      if (err.data?.needs_verification) {
        openCodeStep(err.data.email, password, 0);
        await resendCode();
        return;
      }
      setText('loginErrorBox', err.message || 'Erro ao fazer login.');
      if (err.data?.needs_access_code) {
        $('loginCodeLabel').textContent = 'Seu código de acesso';
        $('btnSendAccessCode').classList.remove('hidden');
      }
      if (err.data?.needs_access_code || err.data?.needs_code || /código/i.test(err.message || '')) { $('loginCodeBox').open = true; $('loginAccessCode').focus(); }
    } finally { submit.disabled = false; }
  });
  // Lost e-mail: registered phone + access code, then the code that goes to the new e-mail.
  // One step at a time: first the request, then only the code and the new password.
  const lostIntro = $('lostIntro')?.textContent || '';
  const lostShow = (sent) => { $('lostFirst').classList.toggle('hidden', sent); $('lostStep').classList.toggle('hidden', !sent); $('lostIntro').textContent = sent ? `Enviamos um código para ${$('lostMail').value.trim()}. Digite aqui e crie uma senha nova. Olhe também a pasta de Spam.` : lostIntro; };
  $('btnLostEmail')?.addEventListener('click', () => { $('lostEmailForm').reset(); lostShow(false); $('btnLostAgain').classList.add('hidden'); $('btnLostGo').textContent = 'Enviar código para o novo e-mail'; setText('lostErr', ''); showAuthForm('lostEmailForm'); });
  $('btnLostBack')?.addEventListener('click', () => {
    setText('lostErr', '');
    if ($('lostStep').classList.contains('hidden')) { showAuthForm('loginForm'); return; }
    lostShow(false); $('btnLostAgain').classList.add('hidden'); $('btnLostGo').textContent = 'Enviar código para o novo e-mail';
  });
  // Google on a new device also asks the access code.
  const authQuery = new URLSearchParams(location.search);
  if (authQuery.get('google_codigo') || authQuery.get('oauth_err')) {
    history.replaceState({}, '', `${location.pathname}?twa=1`);
    setTimeout(() => {
      if (authQuery.get('google_codigo')) { showAuthForm('googleCodeForm'); $('googleCode')?.focus(); } else setText('loginErrorBox', 'Não deu para entrar com o Google. Tente de novo ou use e-mail e senha.');
    }, 0);
  }
  const googleAsk = async (send) => {
    setText('googleCodeErr', ''); $('btnGoogleCode').disabled = true; $('btnGoogleCodeSend').disabled = true;
    try {
      const r = await api('/api/auth/google-code', { method: 'POST', body: JSON.stringify(send ? { send: true } : { code: $('googleCode').value }) });
      if (r.sent) { showToast(r.message); return; }
      $('googleCodeForm').reset(); showAuthForm('loginForm'); await enterApp(false); showToast('Bem-vindo de volta!');
    } catch (err) { setText('googleCodeErr', err.message); } finally { $('btnGoogleCode').disabled = false; $('btnGoogleCodeSend').disabled = false; }
  };
  $('googleCodeForm')?.addEventListener('submit', (e) => { e.preventDefault(); googleAsk(false); });
  $('btnGoogleCodeSend')?.addEventListener('click', () => googleAsk(true));
  $('btnGoogleCodeBack')?.addEventListener('click', () => showAuthForm('loginForm'));
  ['tabHaveAccount', 'btnOpenCreateAccount'].forEach((id) => $(id)?.addEventListener('click', () => { $('lostEmailForm')?.classList.add('hidden'); $('googleCodeForm')?.classList.add('hidden'); }));
  const lostAsk = async (withCode) => {
    setText('lostErr', '');
    $('btnLostGo').disabled = true; $('btnLostAgain').disabled = true;
    try {
      const r = await api('/api/auth/lost-email', { method: 'POST', body: JSON.stringify({ phone: $('lostPhone').value, access_code: $('lostAccess').value, new_email: $('lostMail').value.trim(), ...(withCode ? { code: $('lostCode').value.trim() || '0', new_password: $('lostPwd').value } : {}) }) });
      if (r.sent) {
        lostShow(true); $('btnLostAgain').classList.remove('hidden');
        $('btnLostGo').textContent = 'Confirmar e abrir o aplicativo'; $('lostCode').focus(); showToast(r.message);
      } else { $('lostEmailForm').reset(); showAuthForm('loginForm'); await enterApp(false); showToast(r.message); }
    } catch (err) { setText('lostErr', err.message); } finally { $('btnLostGo').disabled = false; $('btnLostAgain').disabled = false; }
  };
  $('lostEmailForm')?.addEventListener('submit', (e) => { e.preventDefault(); lostAsk(!$('lostStep').classList.contains('hidden')); });
  $('btnLostAgain')?.addEventListener('click', () => lostAsk(false));
  $('btnSendAccessCode')?.addEventListener('click', async () => {
    const btn = $('btnSendAccessCode');
    btn.disabled = true;
    try {
      const r = await api('/api/auth/send-access-code', { method: 'POST', body: JSON.stringify({ email: $('loginEmail').value.trim(), password: $('loginPassword').value }) });
      setText('loginErrorBox', ''); showToast(r.message);
    } catch (err) { setText('loginErrorBox', err.message); } finally { btn.disabled = false; }
  });
  $('regEmail')?.addEventListener('input', () => {
    const v = ($('regEmail')?.value || '').trim();
    const errEl = $('regEmailLiveErr');
    if (!errEl) return;
    if (!v) { errEl.classList.add('hidden'); return; }
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    errEl.classList.toggle('hidden', ok);
  });
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = $('registerForm').querySelector('button[type="submit"]');
    const regErr = $('registerErrorBox');
    regErr?.classList.add('hidden');
    const emailVal = ($('regEmail')?.value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailVal)) {
      $('regEmailLiveErr')?.classList.remove('hidden');
      if (regErr) { regErr.textContent = 'Este e-mail é inválido. Informe um e-mail real (ex.: nome@gmail.com).'; regErr.classList.remove('hidden'); }
      $('regEmail')?.focus();
      return;
    }
    const password = $('regPassword').value;
    submitBtn.disabled = true; submitBtn.textContent = 'Enviando o código...';
    try {
      const res = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ name: $('regName').value.trim(), email: emailVal, password, owner_is_barber: true }) });
      $('registerForm').reset();
      if (res.needs_code) { openCodeStep(res.email, password, res.wait_seconds); return; }
      showAuthForm('loginForm');
      await enterApp(true);
      showToast('Conta criada! Agora complete os dados da barbearia.');
    } catch (err) {
      setText('registerErrorBox', err.message || 'Não foi possível concluir o cadastro.');
    } finally { submitBtn.disabled = false; submitBtn.textContent = 'Continuar e verificar e-mail'; }
  });
  $('btnLogout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    $('appView').classList.add('hidden');
    $('btnLogout').classList.add('hidden');
    $('btnOpenProfile')?.classList.add('hidden');
    $('registerForm')?.classList.add('hidden');
    $('recoverForm')?.classList.add('hidden');
    $('registerSuccessBox')?.classList.add('hidden');
    $('loginForm')?.classList.remove('hidden');
    $('authView').classList.remove('hidden');
    document.body.classList.add('is-auth-screen');
  });

  // --- Navigation Tabs ---
  document.querySelectorAll('.tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `panel-${target}`));
    });
  });

  // --- Brand Header & Subtle Status Banner ---
  function applyBrandHeader() {
    const s = state.settings;
    if (!s) return;
    $('shopTitleHeader').textContent = s.shop_name || 'UltraBarber';
    if (s.brand_highlight_color) $('shopTitleHeader').style.color = s.brand_highlight_color;
    if (s.logo_data_url) {
      $('shopLogoHeader').src = s.logo_data_url;
      $('shopLogoHeader').classList.remove('hidden');
    } else {
      $('shopLogoHeader').classList.add('hidden');
    }
    if (s.theme) applyTheme(s.theme);
  }

  function renderStatusBanner() {
    const banner = $('statusBanner');
    const txt = $('statusBannerText');
    const act = $('statusBannerAction');
    banner.className = 'status-banner hidden';
    act.classList.add('hidden');

    const lic = state.license;
    const upd = state.update;
    if (lic && lic.fraud_blocked) {
      banner.className = 'status-banner banner-danger';
      txt.textContent = `⚠ ${lic.notice} (Código: ${lic.incident_code || 'SEC'})`;
    } else if (lic && (lic.status === 'offline_degraded' || lic.status === 'offline_warning')) {
      banner.className = 'status-banner banner-warn';
      txt.textContent = `⚠ ${lic.notice}`;
    } else if (upd && upd.update_available) {
      // NXS-STD-14: zero manual update button; live asset hash watcher handles real zero-F5 updates automatically
    }

    if (lic) {
      const licLabel = lic.trial_active
        ? `Período de Teste Completo: ${lic.trial_days_left} dia(s) restante(s) · Depois migra para Free automaticamente sem perder dados.`
        : `Plano efetivo: ${String(lic.effective_plan).toUpperCase()} · Status: ${lic.status} · Dias offline: ${lic.offline_days}`;
      $('licenseStatusText').textContent = `${licLabel} | Versão instalada: v2.0.0`;
    }
  }

  // --- Comanda / Cart Logic ---
  function renderCart() {
    const el = $('cartItemsList');
    if (!state.cart.length) {
      el.innerHTML = '<div style="color:#fde68a;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.5);border-radius:10px;padding:8px 11px;font-size:0.82rem;font-weight:700;">✨ Escolha os serviços ou produtos acima para incluir no atendimento e o dia e horário abaixo.</div>';
      $('cartTotalDisplay').textContent = 'R$ 0,00';
      return;
    }
    let total = 0;
    el.innerHTML = state.cart
      .map((it, idx) => {
        const sub = it.unit_cents * it.qty;
        total += sub;
        return `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${it.qty}x ${esc(it.name)}</div>
              <div class="item-meta">${it.item_type === 'product' ? 'Produto' : 'Serviço'} · ${fmtMoney(it.unit_cents)} un.</div>
            </div>
            <div class="item-actions">
              <strong>${fmtMoney(sub)}</strong>
              <button class="btn btn-sm btn-danger" data-cart-del="${idx}" type="button">✕</button>
            </div>
          </div>`;
      })
      .join('');
    $('cartTotalDisplay').textContent = fmtMoney(total);
  }

  function addToCart(item) {
    const existing = state.cart.find((c) => c.item_type === item.item_type && c.ref_id === item.ref_id);
    if (existing) existing.qty += 1;
    else state.cart.push({ ...item, qty: 1 });
    renderCart();
  }

  // Sync Barber Code input <-> Select
  $('saleBarberCode').addEventListener('input', () => {
    const code = $('saleBarberCode').value.trim().toUpperCase();
    const match = state.barbers.find((b) => b.active && String(b.barber_code).toUpperCase() === code);
    if (match) $('saleBarberSelect').value = String(match.id);
  });
  $('saleBarberSelect').addEventListener('change', () => {
    const b = state.barbers.find((x) => String(x.id) === $('saleBarberSelect').value);
    if (b) $('saleBarberCode').value = b.barber_code;
  });

  $('btnFinishSale').addEventListener('click', async () => {
    if (!state.cart.length) return showToast('Inclua ao menos 1 serviço ou produto na comanda.');
    try {
      const { discCents } = typeof computeCartDiscountedTotal === 'function' ? computeCartDiscountedTotal() : { discCents: 0 };
      const isFiado = $('salePayStatus').value === 'pendente';
      let dueDate = '';
      if (isFiado) {
        const sched = ($('fiadoAutoRemind')?.value === 'yes' && $('fiadoRemindAt')?.value) ? $('fiadoRemindAt').value.slice(0, 10) : '';
        dueDate = sched || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      }
      const payload = {
        barber_id: Number($('saleBarberSelect').value) || undefined,
        barber_code: $('saleBarberCode').value.trim() || undefined,
        client_id: Number($('saleClientSelect').value) || undefined,
        client_label: $('saleClientLabel').value.trim() || 'Cliente 01',
        client_phone: ($('fiadoExtraPhone')?.value || '').trim() || undefined,
        discount_cents: discCents || 0,
        payment_status: $('salePayStatus').value,
        payment_method: $('salePayMethod').value,
        payment_notes: $('salePayNotes').value,
        notes: $('saleNotes').value,
        due_date: dueDate || undefined,
        items: state.cart
      };
      const res = await api('/api/sales', { method: 'POST', body: JSON.stringify(payload) });
      state.cart = [];
      $('saleNotes').value = '';
      $('salePayNotes').value = '';
      $('cartPixBox').classList.add('hidden');
      renderCart();
      await refreshAll();
      showToast(`Venda #${res.sale.id} registrada (${fmtMoney(res.sale.total_cents)}) · Comissão: ${fmtMoney(res.sale.commission_cents)}`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnCartPix').addEventListener('click', async () => {
    const totalCents = state.cart.reduce((acc, it) => acc + it.unit_cents * it.qty, 0);
    if (totalCents <= 0) return showToast('Inclua itens na comanda para gerar o Pix.');
    try {
      const codes = state.cart.map((i) => i.code_num || 'P').join('').slice(0, 12);
      const data = await api('/api/pix/charge', { method: 'POST', body: JSON.stringify({ amount_cents: totalCents, txid: `CMD${codes}` }) });
      $('cartPixQr').innerHTML = data.qr_svg || '';
      $('cartPixCode').textContent = data.br_code;
      $('cartPixBox').classList.remove('hidden');
    } catch (err) { showToast(err.message); }
  });
  $('btnCopyCartPix').addEventListener('click', async () => {
    const code = $('cartPixCode').textContent;
    if (code) try { await navigator.clipboard.writeText(code); showToast('Pix da comanda copiado!'); } catch {}
  });

  // --- Render Functions ---
  function renderSelectsAndChips() {
    const activeBarbers = state.barbers.filter((b) => b.active);
    const barberOpts = activeBarbers.map((b) => `<option value="${b.id}">[${esc(b.barber_code)}] ${esc(b.name)} (${b.commission_pct}%)</option>`).join('');
    $('saleBarberSelect').innerHTML = barberOpts || '<option value="">Cadastre um barbeiro</option>';
    $('apptBarber').innerHTML = barberOpts || '<option value="">Cadastre um barbeiro</option>';
    $('blockBarber').innerHTML = barberOpts || '<option value="">Cadastre um barbeiro</option>';
    $('filterBarber').innerHTML = `<option value="">Todos barbeiros</option>${barberOpts}`;
    if (typeof syncMultiShopFilterV325 === 'function') syncMultiShopFilterV325();
    if (activeBarbers[0] && !$('saleBarberCode').value) $('saleBarberCode').value = activeBarbers[0].barber_code;

    const cliOpts = `<option value="">— Cliente Avulso (sem cadastro) —</option>` + state.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    $('saleClientSelect').innerHTML = cliOpts;
    $('apptClient').innerHTML = cliOpts;

    $('apptService').innerHTML = state.services.map((s) => `<option value="${s.id}">#${s.code_num} ${esc(s.name)} — ${fmtMoney(s.price_cents)}</option>`).join('');

    $('quickServicesChips').innerHTML = state.services
      .map((s) => `<button class="quick-chip" data-add-svc="${s.id}" type="button"><span class="num">${s.code_num}.</span>${esc(s.name)} (${fmtMoney(s.price_cents)})</button>`)
      .join('');

    const sellable = state.stock.filter((p) => p.qty > 0);
    $('quickProductsChips').innerHTML = sellable.length
      ? sellable.map((p) => `<button class="quick-chip" data-add-prod="${p.id}" type="button">📦 ${esc(p.name)} (${fmtMoney(p.sale_cents)}) [${p.qty}]</button>`).join('')
      : '<span class="muted">Sem produtos disponíveis em estoque.</span>';
  }

  function renderSales() {
    const filterVal = $('lastServicesFilter')?.value || 'todos';
    const allSales = state.sales || [];
    const canceledAppts = (state.allAppointments || state.appointments || [])
      .filter((a) => String(a.status || '').toLowerCase() === 'cancelado')
      .map((a) => ({
        _kind: 'canceled',
        id: a.id,
        sortAt: a.canceled_at || a.scheduled_at || a.created_at || '',
        client_label: a.client_name || a.client_label || 'Cliente',
        barber_code: a.barber_code || '',
        barber_name: a.barber_name || 'Barbeiro',
        service_name: a.service_name || 'Serviço',
        total_cents: a.price_cents || 0,
        cancel_reason: a.cancel_reason || 'Cancelado',
        scheduled_at: a.scheduled_at || ''
      }));

    const saleRows = allSales
      .filter((s) => {
        if (filterVal === 'finalizados') return s.payment_status === 'pago';
        if (filterVal === 'pendentes') return s.payment_status === 'pendente';
        if (filterVal === 'cancelados') return false;
        return true;
      })
      .map((s) => ({ _kind: 'sale', sortAt: s.created_at || '', s }));

    const merged = (filterVal === 'cancelados')
      ? canceledAppts
      : (filterVal === 'todos' ? [...saleRows, ...canceledAppts] : saleRows);

    merged.sort((a, b) => String(b.sortAt || '').localeCompare(String(a.sortAt || '')));

    $('salesList').innerHTML = merged.length
      ? merged.map((row) => {
          if (row._kind === 'canceled') {
            return `
              <div class="list-item" style="border-left:3px solid rgba(248,113,113,0.65);">
                <div class="item-main">
                  <div class="item-title">${esc(row.client_label)} · ${esc(row.service_name)} · ${fmtMoney(row.total_cents)} <span class="badge badge-danger">CANCELADO</span></div>
                  <div class="item-meta">Barbeiro [${esc(row.barber_code)}] ${esc(row.barber_name)} · Agendado: ${esc(String(row.scheduled_at).replace('T', ' às '))} · Motivo: <strong>${esc(row.cancel_reason)}</strong></div>
                </div>
              </div>`;
          }
          const s = row.s;
          const itemsTxt = (s.items || []).map((i) => `${i.qty}x ${i.name}`).join(', ');
          const isPend = s.payment_status === 'pendente';
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">#${s.id} · ${esc(s.client_label)} · ${fmtMoney(s.total_cents)} ${isPend ? '<span class="badge badge-warn">PENDENTE (FIADO)</span>' : '<span class="badge badge-ok">FINALIZADO (PAGO)</span>'}</div>
                <div class="item-meta">Barbeiro [${esc(s.barber_code)}] ${esc(s.barber_name)} (Comissão ${fmtMoney(s.commission_cents)}) · ${esc(s.payment_method.toUpperCase())} · ${esc(itemsTxt)}</div>
              </div>
              <div class="item-actions">
                ${isPend ? `<button class="btn btn-sm btn-ok" data-pay-sale="${s.id}" type="button">✓ Quitar</button>` : ''}
                <button class="btn btn-sm" data-edit-sale="${s.id}" type="button">✎ Editar</button>
              </div>
            </div>`;
        }).join('')
      : `<div class="muted">Nenhum registro encontrado em "${esc(filterVal)}".</div>`;
  }
  $('lastServicesFilter')?.addEventListener('change', () => {
    renderSales();
    const listEl = $('salesList');
    if (listEl && listEl.classList.contains('hidden')) {
      listEl.classList.remove('hidden');
      $('btnToggleLastServicesEye')?.setAttribute('aria-pressed', 'true');
    }
  });
  $('btnToggleLastServicesEye')?.addEventListener('click', () => {
    const listEl = $('salesList');
    const btn = $('btnToggleLastServicesEye');
    if (!listEl) return;
    const willShow = listEl.classList.contains('hidden');
    listEl.classList.toggle('hidden', !willShow);
    if (btn) btn.setAttribute('aria-pressed', willShow ? 'true' : 'false');
  });

  let agendaViewMode = 'upcoming';
  function renderAppointments() {
    const todayIso = getTodayLocalIso();
    const raw = [...(state.appointments || [])];
    const filtered = raw.filter((a) => {
      if (agendaViewMode === 'history') {
        return a.status === 'concluido';
      }
      return (a.status === 'agendado' || a.status === 'confirmado' || a.status === 'em_execucao') && String(a.scheduled_at || '').slice(0, 10) >= todayIso;
    });
    const sorted = filtered.sort((a, b) =>
      agendaViewMode === 'history'
        ? String(b.scheduled_at || '').localeCompare(String(a.scheduled_at || ''))
        : String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')) || (Number(a.id) - Number(b.id))
    );
    $('appointmentsList').innerHTML = sorted.length
      ? sorted.map((a) => {
          const exBadge = a.is_exclusive ? '<span class="badge badge-gold" style="margin-right:6px;">★ EXCLUSIVO</span>' : '';
          const statusTag = a.status === 'em_execucao'
            ? '<span class="badge badge-ok" style="margin-right:6px;">⚡ EM EXECUÇÃO</span>'
            : (a.cancel_requested_at ? '<span class="badge" style="margin-right:6px;background:rgba(245,158,11,0.2);color:#fde68a;">📢 Cancel. solicitado</span>' : '');
          const ratingHtml = a.client_rating
            ? `<div class="muted" style="font-size:0.78rem;color:#fde68a;margin-top:3px;">${'⭐'.repeat(Number(a.client_rating))} (${a.client_confirmed_executed === 0 ? 'Não executado' : 'Executado'})${a.client_review_comment ? ' — "' + esc(a.client_review_comment) + '"' : ''}</div>`
            : '';
          const actions = agendaViewMode === 'upcoming'
            ? `${a.whatsapp_url ? `<a class="btn btn-sm" href="${esc(a.whatsapp_url)}" target="_blank" rel="noopener" style="border-color:rgba(16,185,129,0.5);color:#6ee7b7;">💬 WhatsApp</a>` : ''}
               <button class="btn btn-sm btn-danger" data-cancel="${a.id}" type="button">Cancelar</button>`
            : `<span class="badge badge-ok">FINALIZADO</span>`;
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${exBadge}${statusTag}${esc(a.scheduled_at.replace('T', ' '))} · ${esc(a.client_name)} — ${esc(a.service_name)}</div>
                <div class="item-meta">Barbeiro [${esc(a.barber_code)}] ${esc(a.barber_name)} · ${fmtMoney(a.price_cents)} ${a.notes ? '· ' + esc(a.notes) : ''}</div>
                ${ratingHtml}
              </div>
              <div class="item-actions">${actions}</div>
            </div>`;
        }).join('')
      : `<div class="muted">${agendaViewMode === 'history' ? 'Nenhum atendimento finalizado encontrado neste filtro.' : 'Nenhum atendimento próximo agendado.'}</div>`;
  }
  $('btnAgendaModeUpcoming')?.addEventListener('click', () => {
    agendaViewMode = 'upcoming';
    $('btnAgendaModeUpcoming')?.classList.add('btn-primary');
    $('btnAgendaModeHistory')?.classList.remove('btn-primary');
    renderAppointments();
  });
  $('btnAgendaModeHistory')?.addEventListener('click', () => {
    agendaViewMode = 'history';
    $('btnAgendaModeHistory')?.classList.add('btn-primary');
    $('btnAgendaModeUpcoming')?.classList.remove('btn-primary');
    renderAppointments();
  });
  $('btnOpenMassCancelModal')?.addEventListener('click', () => {
    $('massCancelErr')?.classList.add('hidden');
    if ($('massCancelPassword')) $('massCancelPassword').value = '';
    $('massCancelRequestModal')?.classList.remove('hidden');
  });
  $('btnCloseMassCancel')?.addEventListener('click', () => $('massCancelRequestModal')?.classList.add('hidden'));
  $('massCancelRequestForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('massCancelErr');
    errEl?.classList.add('hidden');
    try {
      const r = await api('/api/appointments/request-cancel-all', {
        method: 'POST',
        body: JSON.stringify({
          scope: $('massCancelScope')?.value || 'today',
          reason: $('massCancelReason')?.value || '',
          access_code: ($('massCancelAccessCode')?.value || '').trim().toUpperCase(),
          password: $('massCancelPassword')?.value || ''
        })
      });
      $('massCancelRequestModal')?.classList.add('hidden');
      showToast(r.message || '📢 Solicitação enviada aos clientes!');
      await refreshAll();
    } catch (err) {
      if (errEl) { errEl.textContent = err.message || 'Erro ao enviar solicitação.'; errEl.classList.remove('hidden'); }
    }
  });

  function renderBlocks() {
    $('blocksList').innerHTML = state.blocks.length
      ? state.blocks.map((b) => `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${esc(b.barber_name)} · ${esc(b.reason)}</div>
              <div class="item-meta">${esc(b.start_at.replace('T', ' '))} até ${esc(b.end_at.replace('T', ' '))}</div>
            </div>
            <button class="btn btn-sm btn-danger" data-del-block="${b.id}" type="button">Remover</button>
          </div>`).join('')
      : '<div class="muted">Nenhum bloqueio ativo.</div>';
  }

  function renderClients() {
    const target = (state.settings && state.settings.loyalty_target) || 10;
    $('clientsList').innerHTML = state.clients.length
      ? state.clients.map((c) => {
          const ready = c.loyalty_points >= target;
          const regDate = esc((c.created_at || '').slice(0, 10));
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${esc(c.name)} ${ready ? '<span class="badge badge-ok">🎁 Corte Grátis!</span>' : ''} ${c.pending_cents > 0 ? `<span class="badge badge-warn">Pendente: ${fmtMoney(c.pending_cents)}</span>` : ''}</div>
                <div class="item-meta">Cadastro: ${regDate} · WhatsApp: ${esc(c.phone || '—')} · Visitas: ${c.total_visits} · Fidelidade: <strong>${c.loyalty_points}/${target}</strong></div>
              </div>
              <div class="item-actions">
                <button class="btn btn-sm" data-cli-history="${c.id}" type="button">📋 Histórico</button>
                ${ready ? `<button class="btn btn-sm btn-primary" data-redeem="${c.id}" type="button">Resgatar</button>` : ''}
              </div>
            </div>`;
        }).join('')
      : '<div class="muted">Nenhum cliente cadastrado ainda.</div>';
  }

  function renderCashAndCommissions(dash) {
    const list = (dash && dash.commissions_by_barber) || [];
    $('commissionsList').innerHTML = list.length
      ? list.map((b) => `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">[${esc(b.barber_code)}] ${esc(b.name)} (${b.commission_pct}%) ${!b.active ? '<span class="badge badge-danger">DESATIVADO — HISTÓRICO PRESERVADO</span>' : ''}</div>
              <div class="item-meta">${b.sales_count} vendas · Comissão total: ${fmtMoney(b.commission_earned_cents)} · Pago: ${fmtMoney(b.commission_paid_cents)}</div>
            </div>
            <div class="item-actions">
              <span class="badge badge-gold">Saldo a Pagar: ${fmtMoney(b.commission_balance_cents)}</span>
              <button class="btn btn-sm" data-barber-stmt="${b.id}" type="button">🖨 Extrato</button>
            </div>
          </div>`).join('')
      : '<div class="muted">Sem barbeiros cadastrados.</div>';

    $('payoutsHistoryList').innerHTML = state.payouts.length
      ? state.payouts.map((p) => `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${esc(p.barber_name)} · Baixa ${esc(p.payout_type.toUpperCase())} · ${fmtMoney(p.amount_cents)}</div>
              <div class="item-meta">${esc(p.paid_at.slice(0, 16).replace('T', ' '))} · ${esc(p.payment_method.toUpperCase())} · Comprovante: <span class="mono">${esc(p.receipt_hash)}</span></div>
            </div>
            <span class="badge badge-ok">SALVO P/ AMBOS</span>
          </div>`).join('')
      : '<div class="muted">Nenhuma baixa de comissão confirmada ainda.</div>';

    $('cashList').innerHTML = state.cash.length
      ? state.cash.map((c) => `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${esc(c.description)}</div>
              <div class="item-meta">${esc(c.occurred_at.slice(0, 16).replace('T', ' '))} · ${esc(c.payment_method.toUpperCase())}</div>
            </div>
            <div class="item-actions">
              <span class="badge ${c.type === 'entrada' ? 'badge-ok' : 'badge-danger'}">${c.type === 'entrada' ? '+' : '-'} ${fmtMoney(c.amount_cents)}</span>
              <button class="btn btn-sm btn-danger" data-del-cash="${c.id}" type="button" title="Exige Senha Mestra">✕</button>
            </div>
          </div>`).join('')
      : '<div class="muted">Sem lançamentos no caixa.</div>';
    if (typeof renderReceivablesV325 === 'function') renderReceivablesV325();
  }

  function renderTeamAndServices() {
    $('barbersList').innerHTML = state.barbers.map((b) => `
      <div class="list-item">
        <div class="item-main">
          <div class="item-title">[${esc(b.barber_code)}] ${esc(b.name)} ${!b.active ? '<span class="badge badge-danger">DESATIVADO</span>' : '<span class="badge badge-ok">ATIVO</span>'}</div>
          <div class="item-meta">${esc(b.specialty)} · Comissão: ${b.commission_pct}% · Saldo a receber: ${fmtMoney(b.commission_balance_cents)}</div>
        </div>
        <div class="item-actions">
          ${b.active ? `<button class="btn btn-sm btn-primary" data-barber-qr="${b.id}" type="button">📱 QR Portal</button>` : ''}
          ${b.active ? `<button class="btn btn-sm" data-edit-barber="${b.id}" type="button">✎ Editar</button>` : ''}
          <button class="btn btn-sm" data-barber-stmt="${b.id}" type="button">🖨 Extrato</button>
          ${b.active ? `<button class="btn btn-sm btn-danger" data-del-barber="${b.id}" type="button">Desativar</button>` : ''}
        </div>
      </div>`).join('');

    $('servicesList').innerHTML = state.services.map((s, idx) => {
      const seqNum = String(idx + 1).padStart(2, '0');
      const thumb = s.photo_url || '/gallery/corte-degrade.jpg';
      return `
      <div class="list-item" data-svc-row-id="${s.id}">
        <img src="${esc(thumb)}" alt="${esc(s.name)}" class="ub-svc-mini-thumb" loading="lazy">
        <div class="item-main">
          <div class="item-title">${seqNum} · ${esc(s.name)}</div>
          <div class="item-meta">${fmtMoney(s.price_cents)} · ${s.duration_min} min</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="btn btn-sm" data-edit-service="${s.id}" type="button">✏ Editar</button>
          <button class="btn btn-sm btn-danger" data-del-service="${s.id}" type="button">Excluir</button>
        </div>
      </div>`;
    }).join('');
    $('servicesList').querySelectorAll('[data-edit-service]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = Number(btn.dataset.editService);
        if (typeof window.ubOpenEditServiceById === 'function') window.ubOpenEditServiceById(sid);
      });
    });
  }

  function renderStock() {
    const isFreeExpired = Boolean(state.license && String(state.license.plan || '').toLowerCase() === 'free' && !state.license.in_trial);
    $('stockList').innerHTML = state.stock.length
      ? state.stock.map((it, idx) => {
          const low = it.qty <= it.min_qty;
          const lockedByPlan = isFreeExpired && idx >= 5;
          if (lockedByPlan) {
            return `
            <div class="list-item" style="opacity:0.65;border-style:dashed;border-color:rgba(245,158,11,0.45);" title="Contrate um plano para desbloquear recursos">
              <div class="item-main">
                <div class="item-title">🔒 ${esc(it.name)} <span class="badge badge-warn">Bloqueado (Free)</span></div>
                <div class="item-meta">Contrate um plano para desbloquear recursos extras · Qtd atual preservada: <strong>${it.qty}</strong></div>
              </div>
              <div class="item-actions">
                <button class="btn btn-sm btn-primary" data-unlock-plan-tab="1" type="button" title="Contrate um plano para desbloquear recursos">🔓 Planos</button>
              </div>
            </div>`;
          }
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${esc(it.name)} ${low ? '<span class="badge badge-warn">Baixo</span>' : '<span class="badge badge-ok">OK</span>'}</div>
                <div class="item-meta">Barras/QR: <span class="mono">${esc(it.barcode || '—')}</span> · Venda: ${fmtMoney(it.sale_cents)} · Qtd: <strong>${it.qty}</strong> (mín ${it.min_qty})</div>
              </div>
              <div class="item-actions">
                <button class="btn btn-sm" data-stock-adj="${it.id}" data-delta="-1" type="button">-1</button>
                <button class="btn btn-sm btn-primary" data-stock-adj="${it.id}" data-delta="1" type="button">+1</button>
                <button class="btn btn-sm" data-edit-stock="${it.id}" type="button">✎ Editar</button>
                <button class="btn btn-sm btn-danger" data-del-stock="${it.id}" type="button">✕</button>
              </div>
            </div>`;
        }).join('')
      : '<div class="muted">Nenhum produto cadastrado no estoque.</div>';
    $('stockList').querySelectorAll('[data-unlock-plan-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        showToast('Contrate um plano para desbloquear recursos e gerenciar produtos ilimitados!');
        document.querySelector('.tab[data-tab="planos"]')?.click();
      });
    });
  }

  function renderPlans() {
    const curPlan = String((state.user && state.user.plan) || 'free').toLowerCase();
    const tierClassMap = { free: 'plan-tier-free', pro: 'plan-tier-pro', team: 'plan-tier-master', equipe: 'plan-tier-master', pro_master: 'plan-tier-master', master: 'plan-tier-master', empresas: 'plan-tier-enterprise', enterprise: 'plan-tier-enterprise' };
    const idxFallback = ['plan-tier-free', 'plan-tier-pro', 'plan-tier-master', 'plan-tier-enterprise'];
    $('plansGrid').innerHTML = state.plans.map((p, idx) => {
      const pid = String(p.id || '').toLowerCase();
      const isFree = p.price_cents === 0 || pid === 'free';
      const isCurrent = (pid === curPlan) || (curPlan === 'pro_master' && (pid === 'team' || pid === 'equipe'));
      const tierCls = tierClassMap[pid] || idxFallback[idx] || 'plan-tier-free';
      const activeBadge = isCurrent ? `<span class="plan-active-pill">${isFree ? '✓ Gratuito Ativo' : '✓ Plano Ativo'}</span>` : '';
      const btnHtml = isFree
        ? `<button class="btn" data-open-support-only="1" type="button">♥ Apoiar o UltraBarber</button>`
        : `<button class="btn btn-primary" data-checkout-plan="${esc(p.id)}" data-plan-name="${esc(p.name)}" data-plan-cents="${p.price_cents}" type="button">${isCurrent ? '✓ Gerenciar / Renovar' : '⚡ Ativar ' + esc(p.name)}</button>`;
      return `
        <div class="plan-card ${tierCls}">
          <div>
            <span class="badge badge-gold">${esc(p.badge)}</span>${activeBadge}
            <h3 style="margin:6px 0 0;">${esc(p.name)}</h3>
            <div class="plan-price">${isFree ? 'R$ 0 / mês' : fmtMoney(p.price_cents) + ' / mês'}</div>
            <ul class="plan-list">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          </div>
          ${btnHtml}
        </div>`;
    }).join('');
    $('plansGrid').querySelectorAll('[data-open-support-only]').forEach((b) => {
      b.addEventListener('click', () => openModal('modalSupport'));
    });
    $('plansGrid').querySelectorAll('[data-checkout-plan]').forEach((b) => {
      b.addEventListener('click', () => {
        if (typeof window.__ubOpenPlanCheckout === 'function') {
          window.__ubOpenPlanCheckout({
            id: b.dataset.checkoutPlan,
            name: b.dataset.planName,
            monthlyCents: Number(b.dataset.planCents || 0),
            cycle: typeof activePlanCycleV27 !== 'undefined' ? activePlanCycleV27 : 'monthly'
          });
        }
      });
    });
    if (typeof applyPlanCycleDiscountUI === 'function') applyPlanCycleDiscountUI();
  }

  async function updateModularQuote() {
    try {
      const rawExtra = String($('modExtraBarbers')?.value || '0').replace(/\D/g, '').slice(0, 3);
      const extraNum = Math.min(100, parseInt(rawExtra || '0', 10) || 0);
      if ($('modExtraBarbers') && $('modExtraBarbers').value !== '' && $('modExtraBarbers').value !== String(extraNum)) {
        $('modExtraBarbers').value = String(extraNum);
      }
      const res = await api(`/api/plans/modular?shops=${encodeURIComponent($('modShops').value)}&extra_barbers=${encodeURIComponent(extraNum)}`);
      const q = res.quote;
      $('modQuoteDisplay').textContent = `${fmtMoney(q.total_price_cents)} / mês (${q.shops_count} barbearias · ${q.total_barbers} barbeiros)`;
      $('btnActivateModular').dataset.cents = String(q.total_price_cents);
      $('btnActivateModular').dataset.summary = `Rede Modular (${q.shops_count} barbearias · ${q.total_barbers} barbeiros)`;
    } catch {}
  }
  $('modShops').addEventListener('change', updateModularQuote);
  $('modExtraBarbers').addEventListener('input', updateModularQuote);
  $('btnActivateModular').addEventListener('click', () => {
    const cents = Number($('btnActivateModular').dataset.cents || 8990);
    const label = $('btnActivateModular').dataset.summary || 'Empresas / Rede Modular';
    if (typeof window.__ubOpenPlanCheckout === 'function') {
      window.__ubOpenPlanCheckout({
        id: 'empresas',
        name: label,
        monthlyCents: cents,
        cycle: typeof activePlanCycleV27 !== 'undefined' ? activePlanCycleV27 : 'monthly'
      });
    }
  });

  function fillSettingsForm() {
    if (!state.settings) return;
    $('setShopName').value = state.settings.shop_name || '';
    $('setBrandColor').value = state.settings.brand_highlight_color || '#d4a64a';
    $('setLoyalty').value = state.settings.loyalty_target || 10;
    $('setPixKey').value = state.settings.pix_key || '';
    $('setPixName').value = state.settings.pix_merchant_name || '';
    $('setPixCity').value = state.settings.pix_city || 'BRASIL';
    $('setOwnerWa').value = state.settings.owner_whatsapp || '';
    $('setWaWebhook').value = state.settings.whatsapp_webhook_url || '';
    if ($('setWaCloudToken')) $('setWaCloudToken').value = state.settings.whatsapp_cloud_token || '';
    if ($('setWaPhoneId')) $('setWaPhoneId').value = state.settings.whatsapp_phone_id || '';
  }

  $('setLogoFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 180 * 1024) return showToast('Escolha uma logo de até 180 KB (PNG/JPG/WebP).');
    const reader = new FileReader();
    reader.onload = () => { state.pendingLogoData = String(reader.result || ''); showToast('Logo carregada! Clique em "Salvar Configurações".'); };
    reader.readAsDataURL(file);
  });

  // --- Data Loader (Deduplicated Single-Call Bootstrap — 12x fewer requests!) ---
  let _refreshInFlightV75 = null;
  async function refreshAll() {
    if (_refreshInFlightV75) return _refreshInFlightV75;
    _refreshInFlightV75 = (async () => {
      const dateParam = $('filterDate').value ? `date=${encodeURIComponent($('filterDate').value)}` : '';
      const barberParam = $('filterBarber').value ? `barber_id=${encodeURIComponent($('filterBarber').value)}` : '';
      const clientQ = $('clientSearch').value ? `q=${encodeURIComponent($('clientSearch').value)}` : '';
      const qBoot = [dateParam, barberParam, clientQ].filter(Boolean).join('&');

      let dash;
      const offlineModeNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      try {
        if (offlineModeNow) throw new Error('OFFLINE_LOCAL_SNAPSHOT');
        const boot = await api(`/api/bootstrap${qBoot ? '?' + qBoot : ''}`);
        dash = boot.dashboard;
        state.license = dash.license;
        state.barbers = boot.barbers || [];
        state.services = boot.services || [];
        state.clients = boot.clients || [];
        state.cancelDebts = boot.cancel_debts || [];
        state.appointments = boot.appointments || [];
        state.allAppointments = boot.all_appointments || boot.appointments || [];
        state.blocks = boot.blocks || [];
        state.sales = boot.sales || [];
        state.cash = boot.cash || [];
        state.payouts = boot.payouts || [];
        state.stock = boot.stock || [];
        state.plans = boot.plans || [];
        try {
          localStorage.setItem('ub_offline_snapshot', JSON.stringify({
            saved_at: new Date().toISOString(),
            dashboard: dash,
            barbers: state.barbers,
            services: state.services,
            clients: state.clients,
            cancel_debts: state.cancelDebts,
            appointments: state.appointments,
            all_appointments: state.allAppointments,
            blocks: state.blocks,
            sales: state.sales,
            cash: state.cash,
            payouts: state.payouts,
            stock: state.stock,
            plans: state.plans
          }));
        } catch {}
      } catch {
        if (offlineModeNow) {
          try {
            const snap = JSON.parse(localStorage.getItem('ub_offline_snapshot') || 'null');
            if (snap && snap.dashboard) {
              dash = snap.dashboard;
              if (!state.appointments.length && Array.isArray(snap.appointments)) state.appointments = snap.appointments;
              if (!state.allAppointments?.length && Array.isArray(snap.all_appointments)) state.allAppointments = snap.all_appointments;
              if (!state.barbers.length && Array.isArray(snap.barbers)) state.barbers = snap.barbers;
              if (!state.services.length && Array.isArray(snap.services)) state.services = snap.services;
              if (!state.clients.length && Array.isArray(snap.clients)) state.clients = snap.clients;
              if (!state.cash.length && Array.isArray(snap.cash)) state.cash = snap.cash;
              if (!state.blocks.length && Array.isArray(snap.blocks)) state.blocks = snap.blocks;
              if (!state.stock.length && Array.isArray(snap.stock)) state.stock = snap.stock;
              if (!state.plans.length && Array.isArray(snap.plans)) state.plans = snap.plans;
              state.license = dash.license || state.license;
            }
          } catch {}
        }
        if (!dash) {
          try {
            const qAppt = [dateParam, barberParam].filter(Boolean).join('&');
            const [dRes, barbers, services, clients, appts, allApptsRes, blocks, sales, cash, payouts, stock, plansRes] = await Promise.all([
              api('/api/dashboard'),
              api('/api/barbers'),
              api('/api/services'),
              api(`/api/clients${clientQ ? '?' + clientQ : ''}`),
              api(`/api/appointments${qAppt ? '?' + qAppt : ''}`),
              qAppt ? api('/api/appointments') : Promise.resolve(null),
              api('/api/blocks'),
              api('/api/sales'),
              api('/api/cash'),
              api('/api/payouts'),
              api('/api/inventory'),
              api('/api/plans')
            ]);
            dash = dRes;
            state.license = dash.license;
            state.barbers = barbers.barbers;
            state.services = services.services;
            state.clients = clients.clients;
            state.cancelDebts = clients.cancel_debts || [];
            state.appointments = appts.appointments;
            state.allAppointments = allApptsRes ? allApptsRes.appointments : appts.appointments;
            state.blocks = blocks.blocks;
            state.sales = sales.sales;
            state.cash = cash.entries;
            state.payouts = payouts.payouts;
            state.stock = stock.items;
            state.plans = plansRes.plans;
          } catch {
            // Network down fallback: build lightweight dashboard metrics from in-memory / cached state so UI stays usable offline
            dash = {
              license: state.license || { effective_plan: 'free', status: 'offline' },
              appointments_today: (state.appointments || []).length,
              appointments_completed_today: (state.appointments || []).filter((a) => a.status === 'completed').length,
              cash_today: { in_cents: 0, net_cents: 0 },
              cash_month: { in_cents: 0 },
              pending_sales: { total_cents: 0 },
              total_clients: (state.clients || []).length,
              low_stock_count: 0
            };
          }
        }
      }

      $('kpiAppts').textContent = dash.appointments_today;
      $('kpiApptsSub').textContent = `${dash.appointments_completed_today} concluídos hoje`;
      $('kpiCashToday').textContent = fmtMoney(dash.cash_today.in_cents);
      $('kpiCashTodaySub').textContent = `Líquido: ${fmtMoney(dash.cash_today.net_cents)}`;
      $('kpiCashMonth').textContent = fmtMoney(dash.cash_month.in_cents);
      $('kpiPendingSales').textContent = `Pendentes (Fiado): ${fmtMoney(dash.pending_sales.total_cents)}`;
      $('kpiClients').textContent = dash.total_clients;
      $('kpiStockAlert').textContent = dash.low_stock_count > 0 ? `⚠ ${dash.low_stock_count} baixo(s)` : 'Estoque OK';

      renderStatusBanner();
      renderSelectsAndChips();
      renderSales();
      renderAppointments();
      renderBlocks();
      renderClients();
      renderCashAndCommissions(dash);
      renderTeamAndServices();
      renderStock();
      renderPlans();
      if (typeof renderDayServicesV32 === 'function') renderDayServicesV32();
      if (typeof renderMonthlyCalendar === 'function') renderMonthlyCalendar();
      if (typeof renderComandaScheduleSlots === 'function') renderComandaScheduleSlots();
    })().finally(() => { _refreshInFlightV75 = null; });
    return _refreshInFlightV75;
  }

  // --- Form Submissions ---
  $('btnDemoSeed')?.addEventListener('click', async () => {
    try { await api('/api/demo/seed', { method: 'POST' }); await refreshAll(); showToast('Dados de demonstração adicionados!'); }
    catch (err) { showToast(err.message); }
  });

  $('apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          barber_id: Number($('apptBarber').value),
          service_id: Number($('apptService').value),
          client_id: Number($('apptClient').value) || undefined,
          client_label: $('apptClientLabel').value.trim() || 'Cliente 01',
          client_phone: $('apptClientPhone').value.trim(),
          scheduled_at: $('apptDateTime').value,
          notes: $('apptNotes').value
        })
      });
      $('apptNotes').value = '';
      await refreshAll();
      showToast('Agendamento confirmado!');
    } catch (err) { showToast(err.message); }
  });

  $('blockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/blocks', { method: 'POST', body: JSON.stringify({ barber_id: Number($('blockBarber').value), start_at: $('blockStart').value, end_at: $('blockEnd').value, reason: $('blockReason').value }) });
      await refreshAll();
      showToast('Horário bloqueado!');
    } catch (err) { showToast(err.message); }
  });
  $('filterDate').addEventListener('change', refreshAll);
  $('filterBarber').addEventListener('change', refreshAll);
  $('btnClearFilter').addEventListener('click', () => { $('filterDate').value = ''; $('filterBarber').value = ''; refreshAll(); });

  // --- Personal access: one link and one code per client, sent one by one, by search or to everyone. ---
  const accessPicked = new Set();
  const accessChannel = () => document.querySelector('input[name="accessChannel"]:checked')?.value || 'whatsapp';
  const canReceive = (c) => (accessChannel() === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email || '') : String(c.phone || '').replace(/\D/g, '').length >= 10);
  const accessShown = () => {
    const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const q = plain($('accessSearch').value.trim());
    return (state.clients || []).filter((c) => !q || plain(`${c.name} ${c.phone} ${c.email || ''}`).includes(q)).sort((x, y) => String(x.name).localeCompare(String(y.name), 'pt-BR'));
  };
  function paintAccess() {
    const shown = accessShown();
    for (const c of state.clients || []) if (!canReceive(c)) accessPicked.delete(Number(c.id));
    $('accessList').innerHTML = shown.length ? shown.map((c) => {
      const ok = canReceive(c);
      const info = ok ? (accessChannel() === 'email' ? c.email : formatBrPhone(c.phone)) : (accessChannel() === 'email' ? 'sem e-mail' : 'sem WhatsApp');
      return `<label style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,0.14);${ok ? '' : 'opacity:0.55;'}"><input type="checkbox" data-access-id="${Number(c.id)}" ${accessPicked.has(Number(c.id)) ? 'checked' : ''} ${ok ? '' : 'disabled'}><span style="min-width:0;"><strong>${esc(c.name)}</strong><br><small class="muted">${esc(info)}${c.access_sent_at ? ' · já recebeu' : ''}</small></span></label>`;
    }).join('') : '<p class="muted" style="margin:8px 0;">Nenhum cliente encontrado.</p>';
    const able = shown.filter(canReceive);
    $('accessAll').checked = able.length > 0 && able.every((c) => accessPicked.has(Number(c.id)));
    $('accessAll').disabled = !able.length;
    const n = accessPicked.size;
    $('btnAccessSend').disabled = !n;
    $('btnAccessSend').textContent = n ? `Enviar para ${n} ${n === 1 ? 'cliente' : 'clientes'}` : 'Marque pelo menos um cliente';
  }
  function openClientAccess(ids = [], channel = 'whatsapp') {
    accessPicked.clear();
    ids.forEach((id) => accessPicked.add(Number(id)));
    $('accessSearch').value = ''; $('accessRenew').checked = false;
    document.querySelector(`input[name="accessChannel"][value="${channel}"]`).checked = true;
    $('accessPick').classList.remove('hidden'); $('accessQueue').classList.add('hidden');
    paintAccess();
    openModal('modalClientAccess');
  }
  window.ubOpenClientAccess = openClientAccess;
  $('btnClientAccess')?.addEventListener('click', () => openClientAccess());
  $('btnCloseClientAccess')?.addEventListener('click', () => closeModal('modalClientAccess'));
  $('accessSearch')?.addEventListener('input', paintAccess);
  document.querySelectorAll('input[name="accessChannel"]').forEach((el) => el.addEventListener('change', paintAccess));
  $('accessAll')?.addEventListener('change', () => { accessShown().filter(canReceive).forEach((c) => ($('accessAll').checked ? accessPicked.add(Number(c.id)) : accessPicked.delete(Number(c.id)))); paintAccess(); });
  $('accessList')?.addEventListener('change', (e) => { const id = Number(e.target.dataset.accessId); if (!id) return; if (e.target.checked) accessPicked.add(id); else accessPicked.delete(id); paintAccess(); });
  $('btnAccessSend')?.addEventListener('click', async () => {
    const n = accessPicked.size; const channel = accessChannel(); const renew = $('accessRenew').checked;
    const ok = await window.ubDialog.confirm(`Confirmar envio por ${channel === 'email' ? 'e-mail' : 'WhatsApp'} para ${n} ${n === 1 ? 'cliente' : 'clientes'}?${renew ? '\n\nO código antigo de cada um para de valer.' : ''}`);
    if (!ok) return;
    const btn = $('btnAccessSend'); btn.disabled = true; btn.textContent = 'Preparando...';
    try {
      const r = await api('/api/clients/send-access', { method: 'POST', body: JSON.stringify({ client_ids: [...accessPicked], channel, renew }) });
      const box = $('accessQueue');
      $('accessPick').classList.add('hidden'); box.classList.remove('hidden');
      const done = (text) => { box.innerHTML = `<p style="font-weight:700;">${esc(text)}</p><button type="button" class="btn btn-primary" style="width:100%;">Concluir</button>`; box.querySelector('button').onclick = () => { closeModal('modalClientAccess'); refreshAll(); }; };
      if (channel === 'email') {
        done([`${r.sent} ${r.sent === 1 ? 'e-mail enviado' : 'e-mails enviados'}.`, r.failed ? `${r.failed} não saíram; tente de novo mais tarde.` : '', r.left ? `${r.left} ficam para amanhã: o limite é de 50 por dia.` : ''].filter(Boolean).join(' '));
      } else {
        // WhatsApp opens one conversation at a time; the person presses send in each one.
        let i = 0;
        const step = () => {
          if (i >= r.messages.length) { done('Pronto! Todos foram abertos.'); return; }
          const m = r.messages[i];
          box.innerHTML = `<p style="margin-top:0;">${i + 1} de ${r.messages.length}: <strong>${esc(m.name)}</strong></p><a class="btn btn-primary" style="width:100%;text-align:center;display:block;box-sizing:border-box;" target="_blank" rel="noopener" href="${esc(m.url)}">Abrir o WhatsApp de ${esc(m.name)}</a><button type="button" class="btn btn-sm" style="width:100%;margin-top:8px;">Pular</button><p class="muted" style="font-size:0.8rem;">No WhatsApp, toque em enviar e volte aqui para o próximo.</p>`;
          box.querySelector('a').addEventListener('click', () => { i += 1; setTimeout(step, 400); });
          box.querySelector('button').onclick = () => { i += 1; step(); };
        };
        step();
      }
    } catch (err) { showToast(err.message); paintAccess(); }
  });

  $('clientForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const made = await api('/api/clients', {
        method: 'POST',
        body: JSON.stringify({
          name: $('clientName').value,
          phone: $('clientPhone').value,
          email: $('clientEmail')?.value || '',
          notes: $('clientNotes').value,
          allow_booking_without_prepay: Boolean($('clientAllowNoPrepay')?.checked)
        })
      });
      const contact = $('clientPhone').value || $('clientEmail')?.value;
      $('clientName').value = ''; $('clientPhone').value = ''; $('clientNotes').value = '';
      if ($('clientEmail')) $('clientEmail').value = '';
      if ($('clientAllowNoPrepay')) $('clientAllowNoPrepay').checked = false;
      await refreshAll();
      showToast('Cliente cadastrado!');
      if (contact && made?.client && await window.ubDialog.confirm(`Enviar agora o acesso de ${made.client.name}, para marcar horário pelo celular?`)) openClientAccess([made.client.id], made.client.phone ? 'whatsapp' : 'email');
    } catch (err) { showToast(err.message); }
  });
  $('clientSearch').addEventListener('input', refreshAll);

  $('confirmPayoutForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/payout-tickets/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: $('payoutConfirmCode').value.trim(), payment_method: $('payoutConfirmMethod').value })
      });
      $('payoutConfirmCode').value = '';
      await refreshAll();
      showToast(`Baixa confirmada! Comprovante ${res.payout.receipt_hash} salvo para ambos!`);
    } catch (err) { showToast(err.message); }
  });

  $('cashForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/cash', { method: 'POST', body: JSON.stringify({ type: $('cashType').value, payment_method: $('cashMethod').value, description: $('cashDesc').value, amount_cents: Math.round(Number($('cashAmount').value) * 100) }) });
      $('cashDesc').value = ''; $('cashAmount').value = '';
      await refreshAll();
      showToast('Lançamento registrado no caixa!');
    } catch (err) { showToast(err.message); }
  });

  $('barberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const editId = $('barberEditId').value;
      const body = {
        name: $('barberName').value,
        barber_code: $('barberCode').value,
        commission_pct: Number($('barberComm').value),
        pin: $('barberPin').value || undefined,
        email: $('barberEmail')?.value.trim() || '',
        cpf: $('barberCpf')?.value.trim() || '',
        phone: $('barberPhone')?.value.trim() || '',
        specialty: $('barberSpec').value,
        pix_key: $('barberPix').value
      };
      if (editId) await api(`/api/barbers/${editId}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/barbers', { method: 'POST', body: JSON.stringify(body) });
      resetBarberForm();
      await refreshAll();
      showToast(editId ? 'Barbeiro atualizado!' : 'Barbeiro cadastrado com QR Code pronto!');
    } catch (err) { showToast(err.message); }
  });
  function resetBarberForm() {
    $('barberEditId').value = ''; $('barberName').value = ''; $('barberCode').value = ''; $('barberPin').value = ''; $('barberSpec').value = ''; $('barberPix').value = '';
    if ($('barberEmail')) $('barberEmail').value = '';
    if ($('barberCpf')) $('barberCpf').value = '';
    if ($('barberPhone')) $('barberPhone').value = '';
    $('barberFormTitle').textContent = 'Cadastrar Barbeiro (com Código & Senha Própria)';
    $('btnCancelBarberEdit').classList.add('hidden');
  }
  $('btnCancelBarberEdit').addEventListener('click', resetBarberForm);

  $('serviceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const photoUrl = ($('newSvcPhotoUrl')?.value || '').trim();
      const created = await api('/api/services', {
        method: 'POST',
        body: JSON.stringify({
          code_num: $('serviceCodeNum').value ? Number($('serviceCodeNum').value) : undefined,
          name: $('serviceName').value,
          price_cents: Math.round(Number(String($('servicePrice').value || '0').replace(',', '.')) * 100),
          duration_min: Number($('serviceDuration').value),
          ...(photoUrl ? { photo_url: photoUrl } : {})
        })
      });
      if (created && created.service && typeof window.ubPushUndoAction === 'function') {
        window.ubPushUndoAction({ type: 'add_service', service: created.service, label: `Adicionar "${created.service.name}"` });
      }
      $('serviceCodeNum').value = '';
      $('serviceName').value = '';
      $('servicePrice').value = '';
      if ($('newSvcPhotoUrl')) $('newSvcPhotoUrl').value = '';
      if ($('newSvcPhotoPreview')) $('newSvcPhotoPreview').src = '/gallery/corte-degrade.jpg';
      if ($('newSvcPhotoLabel')) $('newSvcPhotoLabel').textContent = 'Foto automática ou escolhida';
      if ($('newSvcGalleryWrap')) $('newSvcGalleryWrap').classList.add('hidden');
      await refreshAll();
      showToast('Serviço adicionado!');
    } catch (err) { showToast(err.message); }
  });

  // Inventory + Barcode Lookup / Camera
  $('barcodeQuickFind').addEventListener('change', async () => {
    const code = $('barcodeQuickFind').value.trim();
    if (!code) return;
    try {
      const res = await api(`/api/inventory/by-code?code=${encodeURIComponent(code)}`);
      if (res.found && res.item) {
        fillStockEdit(res.item);
        showToast(`Produto encontrado: ${res.item.name}`);
      } else {
        $('stockBarcode').value = code;
        showToast('Código novo — preencha o nome para cadastrar!');
      }
    } catch (err) { showToast(err.message); }
  });
  $('btnScanBarcode').addEventListener('click', () => {
    if ('BarcodeDetector' in window) {
      showToast('Aponte o leitor ou digite/bipe o código de barras no campo ao lado.');
      $('barcodeQuickFind').focus();
    } else {
      showToast('Conecte um leitor USB/Bluetooth ou digite o código no campo ao lado.');
      $('barcodeQuickFind').focus();
    }
  });
  function fillStockEdit(it) {
    $('stockEditId').value = it.id;
    $('stockName').value = it.name;
    $('stockBarcode').value = it.barcode || '';
    $('stockSku').value = it.sku || '';
    $('stockQty').value = it.qty;
    $('stockMin').value = it.min_qty;
    $('stockSalePrice').value = (it.sale_cents / 100).toFixed(2);
    $('stockFormTitle').textContent = `Editando Produto: ${it.name}`;
    $('btnCancelStockEdit').classList.remove('hidden');
  }
  function resetStockForm() {
    $('stockEditId').value = ''; $('stockName').value = ''; $('stockBarcode').value = ''; $('stockSku').value = '';
    $('stockFormTitle').textContent = 'Cadastrar / Editar Produto no Estoque';
    $('btnCancelStockEdit').classList.add('hidden');
  }
  $('btnCancelStockEdit').addEventListener('click', resetStockForm);
  $('stockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const editId = $('stockEditId').value;
      const body = {
        name: $('stockName').value, barcode: $('stockBarcode').value, sku: $('stockSku').value,
        qty: Number($('stockQty').value), min_qty: Number($('stockMin').value),
        sale_cents: Math.round(Number($('stockSalePrice').value || 0) * 100)
      };
      if (editId) await api(`/api/inventory/${editId}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/inventory', { method: 'POST', body: JSON.stringify(body) });
      resetStockForm();
      await refreshAll();
      showToast(editId ? 'Produto atualizado!' : 'Produto salvo no estoque!');
    } catch (err) { showToast(err.message); }
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = {
        shop_name: $('setShopName').value,
        brand_highlight_color: $('setBrandColor').value,
        loyalty_target: Number($('setLoyalty').value),
        pix_key: $('setPixKey').value,
        pix_merchant_name: $('setPixName').value,
        pix_city: $('setPixCity').value,
        owner_whatsapp: $('setOwnerWa').value,
        whatsapp_webhook_url: $('setWaWebhook').value,
        whatsapp_cloud_token: $('setWaCloudToken')?.value || '',
        whatsapp_phone_id: $('setWaPhoneId')?.value || '',
        theme: $('themeSelect').value
      };
      if (state.pendingLogoData !== undefined) body.logo_data_url = state.pendingLogoData;
      const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
      state.settings = res.settings; window.UBMundo.loja(state.settings?.owner_whatsapp, state.settings?.phone);
      state.pendingLogoData = undefined;
      applyBrandHeader();
      await refreshAll();
      showToast('Configurações e identidade visual salvas!');
    } catch (err) { showToast(err.message); }
  });

  // Hidden "Meu Código Único de Acesso" viewer (password unlock + 3-min auto-hide + instant hide on copy/leave)
  let myCodeCountdownInt = null;
  let myCodeRevealedVal = '';
  function lockMyAccessCodeBox() {
    if (myCodeCountdownInt) { clearInterval(myCodeCountdownInt); myCodeCountdownInt = null; }
    myCodeRevealedVal = '';
    if ($('myCodeValueText')) $('myCodeValueText').textContent = '';
    if ($('revealCodePwdInput')) $('revealCodePwdInput').value = '';
    $('revealCodeErr')?.classList.add('hidden');
    $('myCodeUnlockedBox')?.classList.add('hidden');
    $('myCodeLockedBox')?.classList.remove('hidden');
  }
  $('btnHideMyCodeNow')?.addEventListener('click', lockMyAccessCodeBox);
  document.addEventListener('visibilitychange', () => { if (document.hidden) lockMyAccessCodeBox(); });
  document.querySelectorAll('.tabs .tab-btn').forEach((tb) => tb.addEventListener('click', lockMyAccessCodeBox));
  $('btnRevealMyCode')?.addEventListener('click', async () => {
    const pwd = $('revealCodePwdInput')?.value || '';
    const errEl = $('revealCodeErr');
    errEl?.classList.add('hidden');
    if (!pwd) {
      if (errEl) { errEl.textContent = 'Digite sua senha para visualizar o código.'; errEl.classList.remove('hidden'); }
      return;
    }
    const btn = $('btnRevealMyCode');
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      const r = await api('/api/settings/reveal-access-code', {
        method: 'POST',
        body: JSON.stringify({ password: pwd })
      });
      myCodeRevealedVal = r.shop_access_code || '';
      if ($('myCodeLabelText')) $('myCodeLabelText').textContent = r.label || 'Seu Código Único de Acesso';
      if ($('myCodeValueText')) $('myCodeValueText').textContent = myCodeRevealedVal;
      if ($('revealCodePwdInput')) $('revealCodePwdInput').value = '';
      $('myCodeLockedBox')?.classList.add('hidden');
      $('myCodeUnlockedBox')?.classList.remove('hidden');
      let remaining = 180;
      const updateTimer = () => {
        const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
        const ss = String(remaining % 60).padStart(2, '0');
        if ($('myCodeTimerText')) $('myCodeTimerText').textContent = `Oculta automaticamente em ${mm}:${ss} (ou imediatamente ao copiar)`;
      };
      updateTimer();
      if (myCodeCountdownInt) clearInterval(myCodeCountdownInt);
      myCodeCountdownInt = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) { lockMyAccessCodeBox(); return; }
        updateTimer();
      }, 1000);
    } catch (err) {
      if (errEl) { errEl.textContent = err.message || 'Senha incorreta.'; errEl.classList.remove('hidden'); }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'OK'; }
    }
  });
  $('btnCopyMyCode')?.addEventListener('click', async () => {
    const val = myCodeRevealedVal;
    if (!val) { lockMyAccessCodeBox(); return; }
    try { await navigator.clipboard.writeText(val); } catch {}
    lockMyAccessCodeBox();
    showToast('✅ Código copiado! Ocultado novamente por segurança.');
  });

  $('adminPinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings/admin-pin', {
        method: 'PUT',
        body: JSON.stringify({
          access_code: ($('curAdminAccessCode')?.value || '').trim().toUpperCase(),
          current_pin: $('curAdminPin').value,
          new_pin: $('newAdminPin').value
        })
      });
      if ($('curAdminAccessCode')) $('curAdminAccessCode').value = '';
      $('curAdminPin').value = ''; $('newAdminPin').value = '';
      showToast('Senha Mestra de Ações Críticas atualizada!');
    } catch (err) { showToast(err.message); }
  });

  $('btnCheckUpdate')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/system/check-update', { method: 'POST' });
      state.update = res.update;
      state.license = res.license;
      renderStatusBanner();
      showToast(res.update.update_available ? `Nova versão v${res.update.latest_version} disponível!` : `Você já está na versão mais recente (v${res.version})!`);
    } catch (err) { showToast(err.message); }
  });

  $('btnExportLgpd').addEventListener('click', async () => {
    try {
      const data = await api('/api/export/json');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `ultrabarber-lgpd-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      URL.revokeObjectURL(url);
      showToast('Backup LGPD JSON exportado!');
    } catch (err) { showToast(err.message); }
  });

  // --- Global Delegated Actions ---
  document.addEventListener('click', async (e) => {
    const addSvc = e.target.closest('[data-add-svc]');
    if (addSvc) {
      const s = state.services.find((x) => String(x.id) === addSvc.getAttribute('data-add-svc'));
      if (s) addToCart({ item_type: 'service', ref_id: s.id, code_num: s.code_num, name: s.name, unit_cents: s.price_cents });
      return;
    }
    const addProd = e.target.closest('[data-add-prod]');
    if (addProd) {
      const p = state.stock.find((x) => String(x.id) === addProd.getAttribute('data-add-prod'));
      if (p) addToCart({ item_type: 'product', ref_id: p.id, name: p.name, unit_cents: p.sale_cents });
      return;
    }
    const cartDel = e.target.closest('[data-cart-del]');
    if (cartDel) { state.cart.splice(Number(cartDel.getAttribute('data-cart-del')), 1); renderCart(); return; }

    const paySale = e.target.closest('[data-pay-sale]');
    if (paySale) {
      const saleId = paySale.getAttribute('data-pay-sale');
      let bd = $('modalQuitarFiado');
      if (!bd) {
        bd = document.createElement('div');
        bd.id = 'modalQuitarFiado';
        bd.className = 'modal-backdrop';
        bd.style.zIndex = '9998';
        document.body.appendChild(bd);
      }
      const nowStr = new Date().toLocaleString(window.UBMundo.local());
      bd.innerHTML = `
        <div class="modal-box" style="max-width:430px;text-align:left;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;">💰 Quitar Dívida (Fiado #${saleId})</h3>
            <button type="button" id="btnCloseQuitarModal" class="btn btn-sm">✕</button>
          </div>
          <p class="muted" style="font-size:0.82rem;margin:0 0 12px;">Confirme a forma de pagamento recebida. A conta sairá dos pendentes e ficará registrada no histórico como <strong>PAGA (era atrasada/fiado · quitada em ${nowStr})</strong>.</p>
          <label class="field" style="margin-bottom:12px;">Forma de Pagamento
            <select id="quitarPayMethodSelect">
              <option value="pix">💠 Pix</option>
              <option value="dinheiro">💵 Dinheiro</option>
              <option value="cartao_debito">💳 Cartão de Débito</option>
              <option value="cartao_credito">💳 Cartão de Crédito</option>
              <option value="outros">📝 Outros</option>
            </select>
          </label>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button type="button" id="btnCancelQuitar" class="btn btn-sm">Cancelar</button>
            <button type="button" id="btnConfirmQuitar" class="btn btn-primary btn-sm">✓ Sim, Confirmar Quitação</button>
          </div>
        </div>
      `;
      bd.classList.remove('hidden');
      const closeQ = () => bd.classList.add('hidden');
      $('btnCloseQuitarModal').onclick = closeQ;
      $('btnCancelQuitar').onclick = closeQ;
      $('btnConfirmQuitar').onclick = async () => {
        const method = $('quitarPayMethodSelect').value || 'pix';
        const labels = { pix: 'Pix', dinheiro: 'Dinheiro', cartao_debito: 'Cartão Débito', cartao_credito: 'Cartão Crédito', outros: 'Outros' };
        try {
          await api(`/api/sales/${saleId}/pay`, {
            method: 'POST',
            body: JSON.stringify({
              payment_method: method,
              paid_note: `Conta atrasada/fiado quitada em ${new Date().toLocaleString(window.UBMundo.local())} via ${labels[method] || method}`
            })
          });
          closeQ();
          await refreshAll();
          showToast(`✓ Dívida quitada via ${labels[method] || method} em ${new Date().toLocaleDateString(window.UBMundo.local())}!`);
        } catch (err) { showToast(err.message); }
      };
      return;
    }

    const editSale = e.target.closest('[data-edit-sale]');
    if (editSale) {
      const pin = await window.ubDialog.prompt('Informe a Senha Mestra para editar esta venda:', '', { secret: true });
      if (!pin) return;
      const newNotes = await window.ubDialog.prompt('Novas observações da venda:', '');
      if (newNotes === null) return;
      try {
        await api(`/api/sales/${editSale.getAttribute('data-edit-sale')}`, { method: 'PUT', body: JSON.stringify({ admin_pin: pin, notes: newNotes }) });
        await refreshAll();
        showToast('Venda editada com auditoria registrada!');
      } catch (err) { showToast(err.message); }
      return;
    }

    const compBtn = e.target.closest('[data-complete]');
    if (compBtn) {
      try {
        const res = await api(`/api/appointments/${compBtn.getAttribute('data-complete')}/complete`, { method: 'POST', body: JSON.stringify({ payment_method: 'pix' }) });
        await refreshAll();
        showToast(`Concluído! Caixa +${fmtMoney(res.price_cents)} · Comissão ${fmtMoney(res.commission_cents)}`);
      } catch (err) { showToast(err.message); }
      return;
    }

    const cancelBtn = e.target.closest('[data-cancel]');
    if (cancelBtn) {
      await api(`/api/appointments/${cancelBtn.getAttribute('data-cancel')}/cancel`, { method: 'POST' }).catch(() => {});
      await refreshAll();
      return;
    }

    const delBlock = e.target.closest('[data-del-block]');
    if (delBlock) { await api(`/api/blocks/${delBlock.getAttribute('data-del-block')}`, { method: 'DELETE' }).catch(() => {}); await refreshAll(); return; }

    const redeemBtn = e.target.closest('[data-redeem]');
    if (redeemBtn) {
      try { await api(`/api/clients/${redeemBtn.getAttribute('data-redeem')}/redeem`, { method: 'POST' }); await refreshAll(); showToast('Corte grátis resgatado!'); }
      catch (err) { showToast(err.message); }
      return;
    }

    const cliHist = e.target.closest('[data-cli-history]');
    if (cliHist) {
      try {
        const res = await api(`/api/clients/${cliHist.getAttribute('data-cli-history')}/history`);
        $('detailModalTitle').textContent = `Histórico — ${res.client.name}`;
        $('detailModalBody').innerHTML = `
          <p class="muted">Cadastrado em: ${esc(res.client.created_at.slice(0, 10))} · Visitas: ${res.client.total_visits} · Fidelidade: ${res.client.loyalty_points} pts</p>
          <div class="list">${res.sales.length ? res.sales.map((s) => `<div class="list-item"><div class="item-main"><div class="item-title">#${s.id} · ${fmtMoney(s.total_cents)} (${esc(s.payment_status.toUpperCase())})</div><div class="item-meta">${esc(s.created_at.slice(0, 16).replace('T', ' '))} · Barbeiro ${esc(s.barber_name)} · ${esc(s.payment_method.toUpperCase())}</div></div></div>`).join('') : '<div class="muted">Nenhum corte/venda registrado.</div>'}</div>`;
        openModal('modalDetail');
      } catch (err) { showToast(err.message); }
      return;
    }

    const qrBtn = e.target.closest('[data-barber-qr]');
    if (qrBtn) {
      try {
        const res = await api(`/api/barbers/${qrBtn.getAttribute('data-barber-qr')}/qr`);
        $('qrModalTitle').textContent = `📱 Portal QR — [${res.barber.barber_code}] ${res.barber.name}`;
        $('barberQrSvg').innerHTML = res.qr_svg;
        $('barberQrUrl').textContent = res.portal_url;
        $('barberQrOpenLink').href = res.portal_url;
        openModal('modalBarberQr');
      } catch (err) { showToast(err.message); }
      return;
    }

    const editBarber = e.target.closest('[data-edit-barber]');
    if (editBarber) {
      const b = state.barbers.find((x) => String(x.id) === editBarber.getAttribute('data-edit-barber'));
      if (b) {
        $('barberEditId').value = b.id; $('barberName').value = b.name; $('barberCode').value = b.barber_code;
        $('barberComm').value = b.commission_pct; $('barberSpec').value = b.specialty; $('barberPix').value = b.pix_key || '';
        if ($('barberEmail')) $('barberEmail').value = b.email || '';
        if ($('barberCpf')) $('barberCpf').value = b.cpf || '';
        if ($('barberPhone')) $('barberPhone').value = b.phone || '';
        $('barberFormTitle').textContent = `Editando Barbeiro: [${b.barber_code}] ${b.name}`;
        $('btnCancelBarberEdit').classList.remove('hidden');
      }
      return;
    }

    const stmtBtn = e.target.closest('[data-barber-stmt]');
    if (stmtBtn) {
      try {
        const res = await api(`/api/barbers/${stmtBtn.getAttribute('data-barber-stmt')}/statement`);
        const b = res.barber;
        const nowD = new Date();
        const curY = nowD.getFullYear();
        const curM = nowD.getMonth() + 1;
        const pad2 = (n) => String(n).padStart(2, '0');
        const mShort = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
        const yearsSet = new Set([curY]);
        (res.sales || []).forEach((s) => { const y = Number(String(s.created_at || '').slice(0, 4)); if (y >= 2020) yearsSet.add(y); });
        (res.payouts || []).forEach((p) => { const y = Number(String(p.paid_at || '').slice(0, 4)); if (y >= 2020) yearsSet.add(y); });
        const years = Array.from(yearsSet).sort((a, c) => c - a);

        $('detailModalTitle').textContent = `Extrato de Comissões — [${b.barber_code}] ${b.name}`;
        let mode = 'full'; // 'full' | 'months' | 'year' | 'range'
        let selYear = curY;
        let selMonths = new Set([curM]);
        let fromDate = `${curY}-${pad2(curM)}-01`;
        let toDate = `${curY}-${pad2(curM)}-${pad2(nowD.getDate())}`;

        function filterArr(arr, key) {
          if (mode === 'full') return arr;
          if (mode === 'year') return arr.filter((x) => String(x[key] || '').startsWith(`${selYear}-`));
          if (mode === 'months') {
            if (!selMonths.size) return [];
            return arr.filter((x) => String(x[key] || '').startsWith(`${selYear}-`) && selMonths.has(Number(String(x[key] || '').slice(5, 7))));
          }
          if (mode === 'range') {
            return arr.filter((x) => {
              const d = String(x[key] || '').slice(0, 10);
              return (!fromDate || d >= fromDate) && (!toDate || d <= toDate);
            });
          }
          return arr;
        }

        function renderStatementV325() {
          const fSales = filterArr(res.sales || [], 'created_at');
          const fPayouts = filterArr(res.payouts || [], 'paid_at');
          const earnedCents = mode === 'full' ? Number(res.balances?.commission_earned_cents || 0) : fSales.reduce((a, s) => a + Number(s.commission_cents || 0), 0);
          const paidCents = mode === 'full' ? Number(res.balances?.commission_paid_cents || 0) : fPayouts.reduce((a, p) => a + Number(p.amount_cents || 0), 0);
          const balCents = mode === 'full' ? Number(res.balances?.commission_balance_cents || 0) : Math.max(0, earnedCents - paidCents);
          let periodLabel = 'Extrato Completo (Todo o Histórico)';
          if (mode === 'year') periodLabel = `Ano Completo — ${selYear}`;
          else if (mode === 'months') {
            const listM = Array.from(selMonths).sort((a, c) => a - c).map((m) => mShort[m - 1]);
            periodLabel = listM.length ? `Meses: ${listM.join(', ')} / ${selYear}` : `Nenhum mês selecionado (${selYear})`;
          } else if (mode === 'range') {
            const br = (d) => d && d.length === 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—';
            periodLabel = `Período: ${br(fromDate)} até ${br(toDate)}`;
          }

          const innerHtml = `
            <p class="muted" style="margin:0 0 10px;">Período: <strong>${esc(periodLabel)}</strong> · Barbeiro: <strong>[${esc(b.barber_code)}] ${esc(b.name)}</strong> · Status: ${b.active ? 'ATIVO' : 'DESATIVADO (Histórico Preservado)'} · Comissão: ${b.commission_pct}%</p>
            <div class="list" style="margin-bottom:10px;">
              <div class="list-item"><strong>Total Comissões Acumuladas</strong><span>${fmtMoney(earnedCents)}</span></div>
              <div class="list-item"><strong>Total Pago (Comprovado)</strong><span>${fmtMoney(paidCents)}</span></div>
              <div class="list-item"><strong>Saldo a Receber</strong><strong style="color:var(--gold);">${fmtMoney(balCents)}</strong></div>
            </div>
            <h4>Comprovantes Pagos (${fPayouts.length})</h4>
            <div class="list" style="margin-bottom:10px;">${fPayouts.length ? fPayouts.map((p) => `<div class="list-item"><span>${esc(String(p.paid_at || '').slice(0, 16).replace('T', ' '))} · ${esc(String(p.payout_type || '').toUpperCase())} · ${esc(p.receipt_hash || '')}</span><strong>${fmtMoney(p.amount_cents)}</strong></div>`).join('') : '<div class="muted">Nenhum comprovante neste período.</div>'}</div>
            <h4>Vendas Registradas (${fSales.length})</h4>
            <div class="list">${fSales.length ? fSales.slice(0, 100).map((s) => `<div class="list-item"><span>#${s.id} · ${esc(String(s.created_at || '').slice(0, 16).replace('T', ' '))} · ${esc(s.client_label)}</span><strong>Comissão ${fmtMoney(s.commission_cents)}</strong></div>`).join('') : '<div class="muted">Nenhuma venda neste período.</div>'}</div>`;

          $('detailModalBody').innerHTML = `
            <div class="stmt-filter-bar no-print" style="flex-direction:column;align-items:stretch;">
              <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                <button type="button" class="btn btn-sm ${mode === 'full' ? 'btn-primary' : ''}" data-st-mode="full">📄 Completo</button>
                <button type="button" class="btn btn-sm ${mode === 'months' ? 'btn-primary' : ''}" data-st-mode="months">🗓️ Escolher Meses</button>
                <button type="button" class="btn btn-sm ${mode === 'range' ? 'btn-primary' : ''}" data-st-mode="range">📆 De Dia X até Dia Y</button>
                <button type="button" class="btn btn-sm ${mode === 'year' ? 'btn-primary' : ''}" data-st-mode="year">📅 Ano Todo</button>
                <button id="btnPrintBarberStmt" type="button" class="btn btn-sm btn-primary" style="margin-left:auto;">🖨 Imprimir Extrato</button>
              </div>
              ${(mode === 'months' || mode === 'year') ? `
                <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                  <select id="stmtYearSel" style="width:auto;">${years.map((y) => `<option value="${y}" ${selYear === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
                  ${mode === 'months' ? `
                    <button type="button" class="btn btn-sm" id="stQ3m">Últimos 3 meses</button>
                    <button type="button" class="btn btn-sm" id="stQ6m">Últimos 6 meses</button>
                    <button type="button" class="btn btn-sm" id="stQAll">Todos (12)</button>
                  ` : ''}
                </div>` : ''}
              ${mode === 'months' ? `
                <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:5px;">
                  ${mShort.map((lbl, idx) => `<button type="button" class="btn btn-sm ${selMonths.has(idx + 1) ? 'btn-primary' : ''}" data-st-m="${idx + 1}" style="padding:4px;">${lbl}</button>`).join('')}
                </div>` : ''}
              ${mode === 'range' ? `
                <div class="form-row" style="margin-bottom:0;">
                  <label class="field">Data Inicial <input id="stFromDate" type="date" value="${esc(fromDate)}"></label>
                  <label class="field">Data Final <input id="stToDate" type="date" value="${esc(toDate)}"></label>
                </div>` : ''}
            </div>
            ${buildBrandedPrintShellV325(`Extrato de Comissões — ${b.name}`, res.shop_name || state.user?.shop_name || 'Barbearia', innerHtml)}`;

          $('detailModalBody').querySelectorAll('[data-st-mode]').forEach((btn) => btn.addEventListener('click', () => { mode = btn.dataset.stMode; renderStatementV325(); }));
          $('stmtYearSel')?.addEventListener('change', (ev) => { selYear = Number(ev.target.value); renderStatementV325(); });
          $('detailModalBody').querySelectorAll('[data-st-m]').forEach((btn) => btn.addEventListener('click', () => {
            const m = Number(btn.dataset.stM);
            if (selMonths.has(m)) selMonths.delete(m); else selMonths.add(m);
            renderStatementV325();
          }));
          $('stQ3m')?.addEventListener('click', () => { selMonths = new Set(); for (let k = 0; k < 3; k++) { const m = curM - k; if (m >= 1) selMonths.add(m); } selYear = curY; renderStatementV325(); });
          $('stQ6m')?.addEventListener('click', () => { selMonths = new Set(); for (let k = 0; k < 6; k++) { const m = curM - k; if (m >= 1) selMonths.add(m); } selYear = curY; renderStatementV325(); });
          $('stQAll')?.addEventListener('click', () => { selMonths = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]); renderStatementV325(); });
          $('stFromDate')?.addEventListener('change', (ev) => { fromDate = ev.target.value; renderStatementV325(); });
          $('stToDate')?.addEventListener('change', (ev) => { toDate = ev.target.value; renderStatementV325(); });
          $('btnPrintBarberStmt')?.addEventListener('click', () => {
            if (mode === 'months' && !selMonths.size) return showToast('Selecione ao menos 1 mês para imprimir.');
            printBrandedDocumentV3210(`Extrato de Comissões — [${b.barber_code}] ${b.name}`, res.shop_name || state.user?.shop_name || 'Barbearia', innerHtml);
          });
        }
        renderStatementV325();
        openModal('modalDetail');
      } catch (err) { showToast(err.message); }
      return;
    }

    const delBarber = e.target.closest('[data-del-barber]');
    if (delBarber) {
      const pin = await window.ubDialog.prompt('Informe a Senha Mestra para desativar este barbeiro (todo o histórico e comissões ficarão salvos):', '', { secret: true });
      if (!pin) return;
      try {
        await api(`/api/barbers/${delBarber.getAttribute('data-del-barber')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) });
        await refreshAll();
        showToast('Barbeiro desativado com segurança. Histórico preservado para impressão!');
      } catch (err) { showToast(err.message); }
      return;
    }

    const delSvc = e.target.closest('[data-del-service]');
    if (delSvc) {
      const sid = Number(delSvc.getAttribute('data-del-service'));
      const snap = state.services.find((s) => Number(s.id) === sid);
      await api(`/api/services/${sid}`, { method: 'DELETE' }).catch(() => {});
      if (snap && typeof window.ubPushUndoAction === 'function') {
        window.ubPushUndoAction({ type: 'delete_service', service: { ...snap }, label: `Excluir "${snap.name}"` });
      }
      await refreshAll();
      showToast('Serviço excluído. Use "↩ Desfazer" no canto esquerdo para restaurar.');
      return;
    }

    const stockAdj = e.target.closest('[data-stock-adj]');
    if (stockAdj) {
      try { await api(`/api/inventory/${stockAdj.getAttribute('data-stock-adj')}/adjust`, { method: 'POST', body: JSON.stringify({ delta: Number(stockAdj.getAttribute('data-delta')), reason: 'Ajuste rápido' }) }); await refreshAll(); }
      catch (err) { showToast(err.message); }
      return;
    }

    const editStock = e.target.closest('[data-edit-stock]');
    if (editStock) {
      const it = state.stock.find((x) => String(x.id) === editStock.getAttribute('data-edit-stock'));
      if (it) fillStockEdit(it);
      return;
    }

    const delStock = e.target.closest('[data-del-stock]');
    if (delStock) {
      const pin = await window.ubDialog.prompt('Informe a Senha Mestra para excluir este produto do estoque:', '', { secret: true });
      if (!pin) return;
      try { await api(`/api/inventory/${delStock.getAttribute('data-del-stock')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) }); await refreshAll(); showToast('Produto excluído.'); }
      catch (err) { showToast(err.message); }
      return;
    }

    const delCash = e.target.closest('[data-del-cash]');
    if (delCash) {
      const pin = await window.ubDialog.prompt('Informe a Senha Mestra para excluir este lançamento de caixa:', '', { secret: true });
      if (!pin) return;
      try { await api(`/api/cash/${delCash.getAttribute('data-del-cash')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) }); await refreshAll(); showToast('Lançamento removido (auditado).'); }
      catch (err) { showToast(err.message); }
      return;
    }

    // Legacy [data-choose-plan] removed in v3.0.0 — paid plans exclusively use #modalPlanCheckout
  });

  // --- Boot ---
  async function boot() {
    let me;
    try {
      me = await api('/api/auth/me');
    } catch {
      $('authView').classList.remove('hidden');
      $('appView').classList.add('hidden');
      $('btnLogout').classList.add('hidden');
      return;
    }
    if (me && me.authenticated && me.user) {
      state.user = me.user;
      state.settings = me.settings; window.UBMundo.loja(state.settings?.owner_whatsapp, state.settings?.phone);
      state.license = me.license;
      state.update = me.update;
      $('authView').classList.add('hidden');
      $('registerForm')?.classList.add('hidden');
      $('appView').classList.remove('hidden');
      $('btnLogout').classList.remove('hidden');
      document.body.classList.remove('is-auth-screen'); $('btnOpenProfile')?.classList.remove('hidden'); // without this a new account had no Profile or Sign out until a reload
      try {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        if ($('apptDateTime') && !$('apptDateTime').value) {
          $('apptDateTime').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(Math.min(20, now.getHours() + 1))}:00`;
        }
        applyBrandHeader();
        fillSettingsForm();
        await refreshAll();
        updateModularQuote();
      } catch (err) {
        console.error('Post-login refresh error:', err);
      }
    } else {
      $('authView').classList.remove('hidden');
      $('appView').classList.add('hidden');
      $('btnLogout').classList.add('hidden');
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('google_signup') === '1' && qs.get('g_email')) {
        $('loginForm')?.classList.add('hidden');
        $('recoverForm')?.classList.add('hidden');
        $('registerForm')?.classList.remove('hidden');
        if ($('regName') && qs.get('g_name')) $('regName').value = qs.get('g_name');
        if ($('regEmail')) $('regEmail').value = qs.get('g_email');
        const gBanner = $('googleSignupBanner');
        if (gBanner) {
          gBanner.classList.remove('hidden');
          $('btnCloseGoogleBanner')?.addEventListener('click', () => gBanner.classList.add('hidden'));
          $('regShop')?.addEventListener('input', () => gBanner.classList.add('hidden'), { once: true });
        }
      }
    }
  }

  // --- V2.1 Enhancements: Pro Master Neon Badge, Shop Backdrop, Cash Eye Privacy, Notifications,
  //     Layout Chips, Separate Area PINs (Owner Desktop Bypass), Christmas Santa Hat + Snow (Dec 20-26 + Preview), Birthday Balloons ---
  const V21_PREVIEW_SEASONAL = false; // Em produção segue rigorosamente o calendário; prévia só ativa se v21OwnerDesktopBypass=true
  const V21_PREVIEW_BIRTHDAY_NAME = '';
  let v21OwnerDesktopBypass = false;
  let cashHidden = localStorage.getItem('ub_cash_eye_hidden') === '1';
  let lastCashInTxt = 'R$ 0,00';
  let lastCashNetTxt = 'Líquido: R$ 0,00';

  function updateCashEyeUI() {
    const valEl = $('kpiCashToday');
    const subEl = $('kpiCashTodaySub');
    const btn = $('btnToggleCashEye');
    if (!valEl || !btn) return;
    if (cashHidden) {
      valEl.textContent = 'R$ •••••';
      if (subEl) subEl.textContent = 'Líquido: R$ •••••';
      btn.textContent = '🙈';
      btn.setAttribute('aria-pressed', 'true');
    } else {
      valEl.textContent = lastCashInTxt;
      if (subEl) subEl.textContent = lastCashNetTxt;
      btn.textContent = '👁';
      btn.setAttribute('aria-pressed', 'false');
    }
  }

  $('btnToggleCashEye')?.addEventListener('click', () => {
    cashHidden = !cashHidden;
    localStorage.setItem('ub_cash_eye_hidden', cashHidden ? '1' : '0');
    updateCashEyeUI();
  });

  // Observe cash KPI updates from refreshDashboard so eye mask stays respected
  const cashObserver = new MutationObserver(() => {
    const v = $('kpiCashToday')?.textContent || '';
    const s = $('kpiCashTodaySub')?.textContent || '';
    if (v && !v.includes('•')) lastCashInTxt = v;
    if (s && !s.includes('•')) lastCashNetTxt = s;
    if (cashHidden && (!v.includes('•') || !s.includes('•'))) updateCashEyeUI();
  });
  if ($('kpiCashToday')) cashObserver.observe($('kpiCashToday'), { childList: true, characterData: true, subtree: true });

  // Sync stock count inside Estoque tab KPI
  const stockListObs = new MutationObserver(() => {
    const c = $('kpiStockCount');
    if (c && state.stock) c.textContent = String(state.stock.length || 0);
  });
  if ($('stockList')) stockListObs.observe($('stockList'), { childList: true });

  // Layout chips inside Planos & Config
  document.querySelectorAll('[data-layout-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = btn.getAttribute('data-layout-theme');
      if ($('themeSelect')) {
        $('themeSelect').value = t;
        $('themeSelect').dispatchEvent(new Event('change'));
      }
      document.querySelectorAll('[data-layout-theme]').forEach((b) => b.classList.toggle('is-active', b === btn));
    });
  });

  // Notifications dropdown in topbar
  const v21Notifs = [
    { icon: '👑', title: 'Plano PRO MASTER ativo', desc: 'Todos os recursos liberados no seu desktop de testes.' },
    { icon: '🎂', title: 'Aniversário hoje: Isaías!', desc: 'Comemore com a equipe da Barbearia Império Real.' },
    { icon: '🎄', title: 'Modo Natalino (Prévia 20–26/12)', desc: 'Gorro no B do Barber + neve suave desativam automaticamente na virada de 26→27/12.' }
  ];
  function renderNotifs() {
    const list = $('notifList');
    const badge = $('notifBadge');
    if (!list || !badge) return;
    badge.textContent = String(v21Notifs.length);
    badge.classList.toggle('hidden', v21Notifs.length === 0);
    list.innerHTML = v21Notifs.length
      ? v21Notifs.map((n) => `<div class="notif-item"><span>${n.icon}</span><div><strong>${n.title}</strong><small>${n.desc}</small></div></div>`).join('')
      : '<div class="muted" style="padding:10px;">Nenhuma notificação pendente.</div>';
  }
  renderNotifs();
  $('btnNotifications')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('notifDropdown')?.classList.toggle('hidden');
  });
  $('btnClearNotifs')?.addEventListener('click', () => {
    v21Notifs.length = 0;
    renderNotifs();
  });
  document.addEventListener('click', (e) => {
    const dd = $('notifDropdown');
    if (dd && !dd.classList.contains('hidden') && !e.target.closest('.notif-wrap')) dd.classList.add('hidden');
  });

  // Separate Area PINs (Caixa & Comissões + Cadastro de Barbeiro) — bypassed in owner desktop mode!
  $('btnSaveAreaPins')?.addEventListener('click', () => {
    const pFin = ($('pinFinanceInput')?.value || '').trim();
    const pBar = ($('pinBarberAdminInput')?.value || '').trim();
    if (pFin && pFin.length >= 4) localStorage.setItem('ub_pin_finance', pFin);
    if (pBar && pBar.length >= 4) localStorage.setItem('ub_pin_barber_admin', pBar);
    toast('✓ Senhas separadas salvas para modo de distribuição!');
  });

  document.querySelectorAll('.tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (v21OwnerDesktopBypass) return;
      const target = btn.getAttribute('data-tab');
      if (target === 'caixa') {
        const reqPin = localStorage.getItem('ub_pin_finance');
        if (reqPin && sessionStorage.getItem('ub_unlocked_finance') !== '1') {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.ubDialog.prompt('🔒 Digite a senha separada de Caixa & Comissões:', '', { secret: true }).then((entered) => {
            if (entered !== reqPin) {
              toast('Senha financeira incorreta.');
              return;
            }
            sessionStorage.setItem('ub_unlocked_finance', '1');
            btn.click();
          });
          return;
        }
      }
    }, true);
  });

  $('barberForm')?.addEventListener('submit', (e) => {
    if (v21OwnerDesktopBypass) return;
    const reqPin = localStorage.getItem('ub_pin_barber_admin');
    if (reqPin && sessionStorage.getItem('ub_unlocked_barber') !== '1') {
      e.preventDefault();
      e.stopImmediatePropagation();
      window.ubDialog.prompt('🔒 Digite a senha separada para Cadastro de Barbeiro:', '', { secret: true }).then((entered) => {
        if (entered !== reqPin) {
          toast('Senha de cadastro de barbeiro incorreta.');
          return;
        }
        sessionStorage.setItem('ub_unlocked_barber', '1');
        $('barberForm')?.requestSubmit();
      });
    }
  }, true);

  // Plan Badge + Shop Backdrop Photo
  function applyV21BrandExtras() {
    const badge = $('ubPlanBadge');
    const bg = $('topbarBgPhoto');
    const planRaw = String(state.user?.plan || state.license?.effective_plan || 'free').toLowerCase();
    if (badge) {
      badge.className = 'ub-plan-badge';
      if (planRaw.includes('master') || planRaw.includes('enterprise')) {
        badge.textContent = '✦ PRO MASTER';
        badge.classList.add('is-pro-master');
      } else if (planRaw.includes('pro') || planRaw.includes('equipe')) {
        badge.textContent = '★ PRO';
        badge.classList.add('is-pro');
      } else {
        badge.textContent = 'FREE';
        badge.classList.add('is-free');
      }
    }
    if (bg) {
      const bgUrl = state.settings?.logo_data_url || '/demo-barbershop-bg.jpg';
      bg.style.backgroundImage = `url('${bgUrl}')`;
    }
    const curTheme = $('themeSelect')?.value || 'barber-gold';
    document.querySelectorAll('[data-layout-theme]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-layout-theme') === curTheme);
    });
  }

  // Seasonal Christmas Hat on "B" of Barber + Snow strictly Dec 20–31 (never outside holiday window)
  function initSeasonalChristmas() {
    const now = new Date();
    const isDecWindow = now.getMonth() === 11 && now.getDate() >= 20 && now.getDate() <= 31;
    if (!isDecWindow) return;
    $('ubSantaHat')?.classList.remove('hidden');
    const cv = $('ubSnowCanvas');
    if (cv) cv.classList.remove('hidden');
    return; // Canvas rendered exclusively by initGroundedSnowV23()
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const flakes = Array.from({ length: 16 }, (_, i) => ({
      x: 10 + (i * 7.8) % (W - 16),
      y: Math.random() * H,
      r: 1.1 + (i % 3) * 0.55,
      vy: 0.16 + (i % 4) * 0.06,
      vx: (Math.random() - 0.5) * 0.14,
      state: 'fall',
      restTick: 0,
      alpha: 0.85
    }));
    function tick() {
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        if (f.state === 'fall') {
          f.y += f.vy;
          f.x += f.vx + Math.sin(f.y * 0.08) * 0.08;
          // Gently accumulate on top of letters (~y=14..18) for a brief moment, then slide down and vanish
          if (f.y >= 14 && f.y <= 17 && Math.random() < 0.03) {
            f.state = 'rest';
            f.restTick = 90 + Math.floor(Math.random() * 110);
          }
        } else if (f.state === 'rest') {
          f.restTick -= 1;
          if (f.restTick <= 0) f.state = 'slide';
        } else {
          f.y += f.vy * 1.45;
          f.alpha -= 0.025;
        }
        if (f.y > H || f.alpha <= 0.02) {
          f.y = -2;
          f.x = 8 + Math.random() * (W - 16);
          f.state = 'fall';
          f.alpha = 0.85;
        }
        ctx.fillStyle = `rgba(240, 249, 255, ${Math.max(0, f.alpha).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // Birthday Widget (floating balloons + cake — respects daily X dismiss in localStorage!)
  function getTodayBdayDismissKey() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `ub_bday_dismissed_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function initBirthdayWidget() {
    if (localStorage.getItem(getTodayBdayDismissKey()) === '1') {
      $('birthdayWidget')?.classList.add('hidden');
      return;
    }
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const todayDDMM = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}`;
    const names = [];
    if (state.settings?.owner_birthday === todayDDMM && state.user?.name) names.push(state.user.name);
    (state.barbers || []).forEach((b) => { if (b.birthday === todayDDMM) names.push(b.name); });
    const activeBdayPreview = v21OwnerDesktopBypass ? 'Isaías' : V21_PREVIEW_BIRTHDAY_NAME;
    if (!names.length && activeBdayPreview) names.push(activeBdayPreview);
    if (!names.length) return;
    if ($('bdayNames')) $('bdayNames').textContent = names.join(' — ');
    $('birthdayWidget')?.classList.remove('hidden');
  }
  $('btnCloseBday')?.addEventListener('click', () => {
    localStorage.setItem(getTodayBdayDismissKey(), '1');
    $('birthdayWidget')?.classList.add('hidden');
    showToast('✓ Aviso de aniversário ocultado por hoje.');
  });

  // --- V2.2 / V2.9 Enhancements: Custom SVG Eye Toggles, Password Recovery, Google SSO, Premium Emblems ---
  const SVG_EYE_OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const SVG_EYE_CLOSED = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const SHOP_ICONS_SVG = {
    mustache: '<svg viewBox="0 0 40 24" width="32" height="22"><defs><linearGradient id="ubG1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#b45309"/></linearGradient></defs><path fill="url(#ubG1)" stroke="#fef9c3" stroke-width="0.9" d="M20 9.5C16.8 3.6 9.8 2 4.8 6.4 2.2 8.7 1.2 12 1.4 15c4.6 1.3 9.4-.2 12.8-2.9 2.2-1.7 4-1.6 5.8 1.2 1.8-2.8 3.6-2.9 5.8-1.2 3.4 2.7 8.2 4.2 12.8 2.9.2-3-.8-6.3-3.4-8.6C30.2 2 23.2 3.6 20 9.5z"/></svg>',
    barberpole: '<svg viewBox="0 0 28 32" width="24" height="28"><rect x="8" y="6" width="12" height="20" rx="5" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.4"/><path d="M8.5 11l11-4v4l-11 4zM8.5 19l11-4v4l-11 4z" fill="#ef4444"/><path d="M8.5 15l11-4v4l-11 4zM8.5 23l11-4v4l-11 3z" fill="#2563eb"/><rect x="7" y="4" width="14" height="3" rx="1.5" fill="#f59e0b"/><rect x="7" y="25" width="14" height="3" rx="1.5" fill="#f59e0b"/><circle cx="14" cy="2.5" r="2" fill="#fde047"/></svg>',
    crown: '<svg viewBox="0 0 32 28" width="28" height="24"><defs><linearGradient id="ubG2" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#d97706"/></linearGradient></defs><path fill="url(#ubG2)" stroke="#fffbeb" stroke-width="1" d="M4 21h24v3.5H4V21zm0-2.5L6.5 7l6.2 5.2L16 4l3.3 8.2L25.5 7 28 18.5H4z"/><circle cx="16" cy="14" r="2" fill="#38bdf8"/><circle cx="10" cy="15" r="1.4" fill="#f43f5e"/><circle cx="22" cy="15" r="1.4" fill="#f43f5e"/></svg>',
    scissors: '<svg viewBox="0 0 28 28" width="26" height="26"><defs><linearGradient id="ubG3" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#e0f2fe"/><stop offset="55%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#f59e0b"/></linearGradient></defs><circle cx="7" cy="7.5" r="3.6" fill="none" stroke="url(#ubG3)" stroke-width="2.4"/><circle cx="7" cy="20.5" r="3.6" fill="none" stroke="url(#ubG3)" stroke-width="2.4"/><path d="M24 5.5L9.8 18M16.5 16.5L24 22.5M9.8 10L14 14" stroke="url(#ubG3)" stroke-width="2.4" stroke-linecap="round"/></svg>',
    razor: '<svg viewBox="0 0 32 28" width="28" height="24"><path d="M4 18L22 6l4 5-16 11z" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1.2"/><path d="M18 19l10 5-2 3-10-5z" fill="#d97706" stroke="#fde047" stroke-width="1"/><circle cx="20" cy="19" r="1.6" fill="#fef08a"/></svg>',
    clipper: '<svg viewBox="0 0 28 30" width="24" height="26"><rect x="7" y="8" width="14" height="19" rx="4" fill="#1e293b" stroke="#fbbf24" stroke-width="1.6"/><path d="M8 8V4h12v4" fill="#cbd5e1"/><path d="M10 4v3M12.5 4v3M15.5 4v3M18 4v3" stroke="#475569" stroke-width="1.2"/><circle cx="14" cy="17" r="2.6" fill="#38bdf8"/></svg>',
    skull: '<svg viewBox="0 0 28 28" width="25" height="25"><path d="M14 3C8.5 3 4.5 7 4.5 12.2c0 3 1.4 5.4 3.5 6.8V23h12v-4c2.1-1.4 3.5-3.8 3.5-6.8C23.5 7 19.5 3 14 3z" fill="#f1f5f9" stroke="#f59e0b" stroke-width="1.4"/><circle cx="10.2" cy="12.5" r="2.2" fill="#0f172a"/><circle cx="17.8" cy="12.5" r="2.2" fill="#0f172a"/><path d="M14 15.5l-1.3 2.2h2.6zM11 23v-2.5M14 23v-2.5M17 23v-2.5" stroke="#0f172a" stroke-width="1.4"/></svg>',
    diamond: '<svg viewBox="0 0 28 28" width="25" height="25"><polygon points="14,3 25,11 14,25 3,11" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.3"/><polygon points="14,3 19,11 14,25 9,11" fill="#818cf8" opacity="0.75"/><line x1="3" y1="11" x2="25" y2="11" stroke="#ffffff" stroke-width="1.2"/></svg>',
    flame: '<svg viewBox="0 0 28 30" width="24" height="26"><path d="M14.5 2C15 8 10 10.5 10 15.5c0 2.5 1.8 4.5 4 4.5 2.5 0 4.5-2 4.5-5 0-2.5-1.2-4.2-2.2-5.5 3.5 1.8 6.2 5.4 6.2 9.8C22.5 24.4 18.8 28 14 28S5.5 24.4 5.5 19.3C5.5 12.5 10.5 8 14.5 2z" fill="#f97316" stroke="#fde047" stroke-width="1.2"/><path d="M14 14c1.8 2 2.8 3.6 2.8 5.6 0 2-1.2 3.4-2.8 3.4s-2.8-1.4-2.8-3.4c0-2 1-3.6 2.8-5.6z" fill="#fef08a"/></svg>',
    lion: '<svg viewBox="0 0 28 28" width="26" height="26"><path d="M14 2.5L4.5 6.5v7c0 5.8 4 10.7 9.5 12.2 5.5-1.5 9.5-6.4 9.5-12.2v-7L14 2.5z" fill="#b45309" stroke="#fde047" stroke-width="1.5"/><path d="M14 7.2l2 4 4.4.6-3.2 3.1.8 4.4-4-2.1-4 2.1.8-4.4-3.2-3.1 4.4-.6z" fill="#fef08a"/></svg>',
    star: '<svg viewBox="0 0 28 28" width="25" height="25"><path d="M14 2.5l3.5 7.2 7.9 1.1-5.7 5.6 1.3 7.8L14 20.5l-7 3.7 1.3-7.8-5.7-5.6 7.9-1.1z" fill="#fbbf24" stroke="#fef9c3" stroke-width="1.3"/></svg>',
    none: ''
  };

  // Password eye toggles on Login & Register
  document.querySelectorAll('[data-toggle-pwd]').forEach((btn) => {
    btn.innerHTML = SVG_EYE_OPEN;
    btn.addEventListener('click', () => {
      const inp = $(btn.getAttribute('data-toggle-pwd'));
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.innerHTML = show ? SVG_EYE_CLOSED : SVG_EYE_OPEN;
    });
  });

  // Password Recovery & SSO buttons
  $('btnOpenRecover')?.addEventListener('click', () => {
    $('loginForm')?.classList.add('hidden');
    $('registerForm')?.classList.add('hidden');
    $('recoverForm')?.classList.remove('hidden');
    $('recoverStepInput')?.classList.remove('hidden');
    $('recoverStepSent')?.classList.add('hidden');
    $('recoverErrorBox')?.classList.add('hidden');
  });
  const closeRecoverToLogin = () => {
    $('recoverForm')?.classList.add('hidden');
    $('loginForm')?.classList.remove('hidden');
  };
  $('btnCancelRecover')?.addEventListener('click', closeRecoverToLogin);
  $('btnRecoverBackLogin')?.addEventListener('click', closeRecoverToLogin);
  $('btnRecoverAnother')?.addEventListener('click', () => {
    $('recoverStepSent')?.classList.add('hidden');
    $('recoverStepInput')?.classList.remove('hidden');
    $('recoverErrorBox')?.classList.add('hidden');
    $('recoverIdentifier')?.focus();
  });
  $('btnToggleRecoverHelp')?.addEventListener('click', () => {
    const p = $('recoverHelpPanel');
    if (!p) return;
    p.classList.toggle('hidden');
    if (!p.classList.contains('hidden') && $('recHelpContact') && !$('recHelpContact').value && $('recoverIdentifier')?.value) {
      $('recHelpContact').value = $('recoverIdentifier').value.trim();
    }
  });
  $('btnSendRecoverHelp')?.addEventListener('click', async () => {
    const contact = ($('recHelpContact')?.value || '').trim();
    const message = ($('recHelpMsg')?.value || '').trim();
    const fb = $('recHelpFeedback');
    if (!contact || message.length < 4) {
      if (fb) { fb.style.color = '#fca5a5'; fb.textContent = 'Informe seu contato e descreva o erro.'; }
      return;
    }
    const b = $('btnSendRecoverHelp');
    if (b) { b.disabled = true; b.textContent = 'Enviando...'; }
    try {
      const r = await api('/api/support/ticket', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Recuperação de Acesso',
          contact,
          subject: 'Ajuda na Recuperação de Conta (UltraBarber)',
          message
        })
      });
      if (fb) { fb.style.color = '#6ee7b7'; fb.textContent = `✅ ${r.message || 'Solicitação enviada para nossa base! Um agente vai verificar e responder.'}`; }
      if ($('recHelpMsg')) $('recHelpMsg').value = '';
    } catch (err) {
      if (fb) { fb.style.color = '#fca5a5'; fb.textContent = err.message || 'Erro ao enviar solicitação.'; }
    } finally {
      if (b) { b.disabled = false; b.textContent = 'Enviar solicitação de ajuda'; }
    }
  });
  let lastRecoveryEmail = '';
  $('recoverForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const idf = ($('recoverIdentifier')?.value || '').trim();
    const resEl = $('recoverResult');
    const errBox = $('recoverErrorBox');
    const showRecError = (msg) => {
      if (errBox) {
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
      }
    };
    if (errBox) errBox.classList.add('hidden');
    const submitBtn = $('recoverForm')?.querySelector('button[type="submit"]');
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(idf);
    const digits = idf.replace(/\D/g, '');
    const isPhone = !isEmail && /^[\d\s()+-]+$/.test(idf) && digits.length >= 10 && digits.length <= 15;
    if (!isEmail && !isPhone) {
      showRecError('Informe um e-mail válido (ex: nome@gmail.com) ou um telefone completo com DDD/DDI (10 a 15 dígitos). Não digite seu nome.');
      $('recoverIdentifier')?.focus();
      return;
    }
    const mode = 'password';
    const secVal = ($('recoverSecValue')?.value || '').trim();
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Verificando e enviando...'; }
    try {
      const r = await api('/api/auth/recover', {
        method: 'POST',
        body: JSON.stringify({ identifier: idf, mode, sec_value: secVal })
      });
      lastRecoveryEmail = r.recovery_email || (isEmail ? idf.toLowerCase() : '');
      $('recoverStepInput')?.classList.add('hidden');
      $('recoverStepSent')?.classList.remove('hidden');
      if ($('recoverSentTitle')) {
        $('recoverSentTitle').textContent = r.routed_to_bell
          ? '🔔 Solicitação enviada ao Gerente'
          : (r.needs_code_confirm ? '📧 E-mail enviado' : '✅ Código verificado');
      }
      if ($('recoverSpamTip')) {
        $('recoverSpamTip').classList.toggle('hidden', !r.needs_code_confirm);
      }
      if ($('recoverConfirmWrap')) {
        $('recoverConfirmWrap').classList.toggle('hidden', !r.needs_code_confirm);
      }
      $('recoverConfirmErr')?.classList.add('hidden');
      if ($('recoverOtpCode')) $('recoverOtpCode').value = '';
      if ($('recoverNewPwd')) $('recoverNewPwd').value = '';
      if (resEl) {
        resEl.textContent = r.message || '';
      }
      if (r.needs_code_confirm) {
        showToast('📧 E-mail enviado! Confira sua caixa de entrada e spam.');
        $('recoverOtpCode')?.focus();
      } else {
        showToast(r.routed_to_bell ? '🔔 Solicitação enviada ao Gerente!' : '✅ Verificado!');
      }
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Enviar Recuperação'; }
    } catch (err) {
      showRecError(err.message || 'Esta conta não está cadastrada. Verifique o e-mail ou o número de telefone se está correto e tente novamente.');
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Enviar Recuperação'; }
    }
  });
  $('btnConfirmRecoverPwd')?.addEventListener('click', async () => {
    const code = ($('recoverOtpCode')?.value || '').trim();
    const newPassword = $('recoverNewPwd')?.value || '';
    const errEl = $('recoverConfirmErr');
    const showCErr = (m) => { if (errEl) { errEl.textContent = m; errEl.classList.remove('hidden'); } };
    errEl?.classList.add('hidden');
    if (!/^\d{6,8}$/.test(code)) {
      showCErr('Digite o código numérico (6 a 8 dígitos) recebido no seu e-mail.');
      $('recoverOtpCode')?.focus();
      return;
    }
    if (newPassword.length < 6) {
      showCErr('A nova senha deve ter pelo menos 6 caracteres.');
      $('recoverNewPwd')?.focus();
      return;
    }
    const btn = $('btnConfirmRecoverPwd');
    if (btn) { btn.disabled = true; btn.textContent = 'Validando código...'; }
    try {
      const r = await api('/api/auth/recover/confirm', {
        method: 'POST',
        body: JSON.stringify({ email: lastRecoveryEmail, code, new_password: newPassword })
      });
      showToast(r.message || '✅ Senha redefinida com sucesso!');
      if ($('loginEmail') && lastRecoveryEmail) $('loginEmail').value = lastRecoveryEmail;
      closeRecoverToLogin();
      $('loginPassword')?.focus();
    } catch (err) {
      showCErr(err.message || 'Código inválido ou expirado.');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✅ Confirmar nova senha'; }
    }
  });
  fetch('/api/auth/providers', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((prov) => {
      if (prov && prov.google && prov.google.enabled === false) {
        document.querySelectorAll('[data-sso]').forEach((b) => { b.hidden = true; });
      }
    })
    .catch(() => {});
  document.querySelectorAll('[data-sso]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/auth/google/start', { redirect: 'manual' });
        if (res.type === 'opaqueredirect' || res.status === 302 || res.status === 301) {
          window.location.href = '/api/auth/google/start';
          return;
        }
        const data = await res.json().catch(() => ({}));
        showToast(data.error || 'Login oficial Google OAuth aguardando credenciais GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET na Vercel.', true);
      } catch {
        window.location.href = '/api/auth/google/start';
      }
    });
  });

  // Shop Name Gradient & Icon live switcher (clears any inline solid color so gradients ALWAYS show!)
  function applyShopStylePrefs() {
    const grad = localStorage.getItem('ub_shop_grad') || 'is-neon-nexus';
    const ico = localStorage.getItem('ub_shop_icon') || 'mustache';
    const titleEl = $('shopTitleHeader');
    if (titleEl) {
      titleEl.style.background = '';
      titleEl.style.webkitBackgroundClip = '';
      titleEl.style.backgroundClip = '';
      titleEl.style.color = '';
      titleEl.className = `brand-shop-title ${grad}`;
    }
    const icoEl = $('shopHeaderIcon');
    if (icoEl) {
      icoEl.innerHTML = SHOP_ICONS_SVG[ico] || '';
      icoEl.classList.toggle('hidden', ico === 'none');
    }
    if ($('shopNameGradientSelect')) $('shopNameGradientSelect').value = grad;
    if ($('shopIconSelect')) $('shopIconSelect').value = ico;
  }
  $('shopNameGradientSelect')?.addEventListener('change', (e) => {
    localStorage.setItem('ub_shop_grad', e.target.value);
    applyShopStylePrefs();
  });
  $('shopIconSelect')?.addEventListener('change', (e) => {
    localStorage.setItem('ub_shop_icon', e.target.value);
    applyShopStylePrefs();
  });

  // Replace Cash Eye Emoji with crisp custom SVG
  const _origUpdateCashEyeUI = updateCashEyeUI;
  function updateCashEyeSvg() {
    _origUpdateCashEyeUI();
    const btn = $('btnToggleCashEye');
    if (btn) btn.innerHTML = cashHidden ? SVG_EYE_CLOSED : SVG_EYE_OPEN;
  }
  $('btnToggleCashEye')?.addEventListener('click', () => setTimeout(updateCashEyeSvg, 10));

  // Comanda V2.2: Conditional Barber & Client Inputs, Instant Search Filter, Outros Custom Items, Discounts, Split Pay & Pix Pending Flow
  function syncComandaSelectLocks() {
    const bSel = $('saleBarberSelect');
    const bInp = $('saleBarberCode');
    if (bSel && bInp) {
      if (!bSel.querySelector('option[value="__outros__"]')) {
        bSel.insertAdjacentHTML('beforeend', '<option value="__outros__">Outros (Barbeiro avulso / não cadastrado)</option>');
      }
      const isOtherB = bSel.value === '__outros__';
      bInp.disabled = !isOtherB;
      bInp.placeholder = isOtherB ? 'Digite o nome/código do barbeiro' : 'Barbeiro selecionado na lista';
      if (!isOtherB) {
        const b = state.barbers.find((x) => String(x.id) === bSel.value);
        bInp.value = b ? b.name : '';
      } else if (state.barbers.some((x) => x.name === bInp.value)) {
        bInp.value = '';
      }
    }
    const cSel = $('saleClientSelect');
    const cInp = $('saleClientLabel');
    if (cSel && cInp) {
      const isAvulso = !cSel.value;
      cInp.disabled = !isAvulso;
      cInp.placeholder = isAvulso ? 'Digite o nome (opcional)' : 'Cliente selecionado na lista';
      if (!isAvulso) {
        const c = state.clients.find((x) => String(x.id) === cSel.value);
        cInp.value = c ? c.name : '';
      }
    }
  }
  $('saleBarberSelect')?.addEventListener('change', syncComandaSelectLocks);
  $('saleClientSelect')?.addEventListener('change', syncComandaSelectLocks);

  // Smart button text: Pago -> "Concluir Pagamento" | Pendente (Fiado) -> "Concluir Venda (Fiado)"
  function syncFinishBtnLabel() {
    const btn = $('btnFinishSale');
    if (!btn) return;
    btn.textContent = $('salePayStatus')?.value === 'pendente' ? '✓ Concluir Venda (Fiado)' : '✓ Concluir Pagamento';
  }
  $('salePayStatus')?.addEventListener('change', syncFinishBtnLabel);

  // Populate Service & Product Dropdowns (Outros first) + Instant Search Filter (e.g., "BA")
  function populateComandaDropdowns(filterText = '') {
    const q = filterText.trim().toLowerCase();
    const svcs = state.services.filter((s) => !q || `${s.code_num} ${s.name}`.toLowerCase().includes(q));
    const prods = state.stock.filter((p) => p.qty > 0 && (!q || `${p.sku || ''} ${p.name}`.toLowerCase().includes(q)));
    if ($('quickServiceDropdown')) {
      $('quickServiceDropdown').innerHTML =
        '<option value="__outros__">Outros (digitar serviço)</option>' +
        svcs.map((s) => `<option value="${s.id}">${String(s.code_num).padStart(2, '0')} · ${esc(s.name)} — ${fmtMoney(s.price_cents)}</option>`).join('');
      if (q && svcs.length) $('quickServiceDropdown').value = String(svcs[0].id);
    }
    if ($('quickProductDropdown')) {
      $('quickProductDropdown').innerHTML =
        '<option value="__outros__">Outros (digitar produto)</option>' +
        prods.map((p, idx) => `<option value="${p.id}">${String(idx + 1).padStart(2, '0')} · ${esc(p.name)} — ${fmtMoney(p.sale_cents)} (${p.qty})</option>`).join('');
      if (q && prods.length) $('quickProductDropdown').value = String(prods[0].id);
    }
    if ($('quickServicesChips')) {
      $('quickServicesChips').innerHTML = svcs.map((s) => `<button class="quick-chip" data-add-svc="${s.id}" type="button"><span class="num">${s.code_num}.</span>${esc(s.name)} (${fmtMoney(s.price_cents)})</button>`).join('') || '<span class="muted">Nenhum serviço encontrado.</span>';
    }
    if ($('quickProductsChips')) {
      $('quickProductsChips').innerHTML = prods.map((p) => `<button class="quick-chip" data-add-prod="${p.id}" type="button">${esc(p.name)} (${fmtMoney(p.sale_cents)}) [${p.qty}]</button>`).join('') || '<span class="muted">Nenhum produto encontrado.</span>';
    }
  }
  $('comandaItemSearch')?.addEventListener('input', (e) => populateComandaDropdowns(e.target.value));
  $('quickServiceDropdown')?.addEventListener('change', () => $('customServiceRow')?.classList.toggle('hidden', $('quickServiceDropdown').value !== '__outros__'));
  $('quickProductDropdown')?.addEventListener('change', () => $('customProductRow')?.classList.toggle('hidden', $('quickProductDropdown').value !== '__outros__'));
  $('btnAddServiceDrop')?.addEventListener('click', () => {
    const val = $('quickServiceDropdown')?.value;
    if (val === '__outros__') { $('customServiceRow')?.classList.remove('hidden'); $('customSvcName')?.focus(); return; }
    const s = state.services.find((x) => String(x.id) === val);
    if (s) addToCart({ item_type: 'service', ref_id: s.id, name: s.name, unit_cents: s.price_cents, code_num: s.code_num });
  });
  function parseCustomPriceCents(raw) {
    const clean = String(raw || '').trim().replace(/[^\d,\.]/g, '').replace(',', '.');
    if (!clean) return 0;
    const num = Number(clean);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(9999999, Math.round(num * 100));
  }
  $('btnConfirmCustomSvc')?.addEventListener('click', async () => {
    const name = ($('customSvcName')?.value || '').trim();
    if (name.length < 2) { showToast('Digite o nome do serviço personalizado.', true); $('customSvcName')?.focus(); return; }
    const cents = parseCustomPriceCents($('customSvcPrice')?.value);
    if (cents < 1) { showToast('Informe um valor válido (mínimo simbólico R$ 0,01 — valor 0 não é permitido).', true); $('customSvcPrice')?.focus(); return; }
    if (cents >= 50000) {
      const ok = await showUbMiniDialog({
        title: 'Confirmar Valor do Serviço',
        message: `Você informou ${fmtMoney(cents)} para "${name}". Confirma esse valor?`,
        confirmText: '✓ Sim, Confirmar',
        cancelText: 'Não, Editar'
      });
      if (!ok) { $('customSvcPrice')?.focus(); return; }
    }
    addToCart({ item_type: 'service', ref_id: 0, name, unit_cents: cents, code_num: '0' });
    $('customSvcName').value = ''; $('customSvcPrice').value = ''; $('customServiceRow')?.classList.add('hidden');
  });
  $('btnAddProductDrop')?.addEventListener('click', () => {
    const val = $('quickProductDropdown')?.value;
    if (val === '__outros__') { $('customProductRow')?.classList.remove('hidden'); $('customProdName')?.focus(); return; }
    const p = state.stock.find((x) => String(x.id) === val);
    if (p) addToCart({ item_type: 'product', ref_id: p.id, name: p.name, unit_cents: p.sale_cents });
  });
  $('btnConfirmCustomProd')?.addEventListener('click', async () => {
    const name = ($('customProdName')?.value || '').trim();
    if (name.length < 2) { showToast('Digite o nome do produto personalizado.', true); $('customProdName')?.focus(); return; }
    const cents = parseCustomPriceCents($('customProdPrice')?.value);
    if (cents < 1) { showToast('Informe um valor válido (mínimo simbólico R$ 0,01 — valor 0 não é permitido).', true); $('customProdPrice')?.focus(); return; }
    if (cents >= 50000) {
      const ok = await showUbMiniDialog({
        title: 'Confirmar Valor do Produto',
        message: `Você informou ${fmtMoney(cents)} para "${name}". Confirma esse valor?`,
        confirmText: '✓ Sim, Confirmar',
        cancelText: 'Não, Editar'
      });
      if (!ok) { $('customProdPrice')?.focus(); return; }
    }
    addToCart({ item_type: 'product', ref_id: 0, name, unit_cents: cents });
    $('customProdName').value = ''; $('customProdPrice').value = ''; $('customProductRow')?.classList.add('hidden');
  });

  // Discount & Split Pay live calculation
  function computeCartDiscountedTotal() {
    const rawTotal = state.cart.reduce((acc, it) => acc + it.unit_cents * it.qty, 0);
    const dtype = $('discountType')?.value || 'none';
    const dval = Math.max(0, Number($('discountValue')?.value || 0));
    const scope = $('discountScope')?.value || 'total';
    let discCents = 0;
    if (dtype === 'percent' && dval > 0) {
      const pct = Math.min(100, dval);
      if (scope === 'total') discCents = Math.round(rawTotal * (pct / 100));
      else {
        const idx = Number(scope.replace('item:', ''));
        const it = state.cart[idx];
        if (it) discCents = Math.round(it.unit_cents * it.qty * (pct / 100));
      }
    } else if (dtype === 'fixed' && dval > 0) {
      discCents = Math.min(rawTotal, Math.round(dval * 100));
    }
    const finalTotal = Math.max(0, rawTotal - discCents);
    if ($('cartTotalDisplay')) $('cartTotalDisplay').textContent = fmtMoney(finalTotal);
    if ($('cartDiscountLine')) $('cartDiscountLine').textContent = discCents > 0 ? `Subtotal ${fmtMoney(rawTotal)} − Desconto ${fmtMoney(discCents)}` : '';
    if (!$('splitPayRow')?.classList.contains('hidden')) {
      const p1 = Math.round(Number($('splitPay1Amt')?.value || 0) * 100);
      const rem = Math.max(0, finalTotal - p1);
      if ($('splitPay2Amt')) $('splitPay2Amt').value = (rem / 100).toFixed(2);
    }
    return { rawTotal, discCents, finalTotal };
  }
  ['discountType', 'discountValue', 'discountScope', 'splitPay1Amt'].forEach((id) => {
    $(id)?.addEventListener('input', computeCartDiscountedTotal);
    $(id)?.addEventListener('change', computeCartDiscountedTotal);
  });
  $('btnToggleSplitPay')?.addEventListener('click', () => {
    $('splitPayRow')?.classList.toggle('hidden');
    computeCartDiscountedTotal();
  });

  // Sync discount scope items + editable price on cart changes
  const cartObs = new MutationObserver(() => {
    const sc = $('discountScope');
    if (sc) {
      const prev = sc.value;
      sc.innerHTML = '<option value="total">Na comanda inteira</option>' +
        state.cart.map((it, idx) => `<option value="item:${idx}">Apenas: ${esc(it.name)}</option>`).join('');
      if ([...sc.options].some((o) => o.value === prev)) sc.value = prev;
    }
    computeCartDiscountedTotal();
  });
  if ($('cartItemsList')) cartObs.observe($('cartItemsList'), { childList: true });

  // Print Pix QR
  $('btnPrintCartPix')?.addEventListener('click', () => window.print());

  // Re-populate dropdowns & locks whenever barbers/services/clients/stock refresh
  const svcObs = new MutationObserver(() => {
    populateComandaDropdowns($('comandaItemSearch')?.value || '');
    syncComandaSelectLocks();
  });
  if ($('saleBarberSelect')) svcObs.observe($('saleBarberSelect'), { childList: true });

  // Thicker Accumulating Snow Drift over Barber letters (overrides v2.1 simple flakes)
  function initThickerSnowDrift() {
    const cv = $('ubSnowCanvas');
    if (!cv || cv.classList.contains('hidden')) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    let driftThickness = 0.5;
    let shedding = false;
    const chunks = [];
    const flakes = Array.from({ length: 22 }, (_, i) => ({
      x: 6 + (i * 6.4) % (W - 12),
      y: Math.random() * H,
      r: 0.9 + (i % 3) * 0.45,
      vy: 0.14 + (i % 4) * 0.05
    }));
    function frame() {
      ctx.clearRect(0, 0, W, H);
      // Draw soft accumulating snow cap along top of "Barber" letters (~y=14)
      if (driftThickness > 0.3) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.92)';
        ctx.beginPath();
        ctx.moveTo(18, 15);
        for (let x = 18; x <= 96; x += 6) {
          const bump = Math.sin(x * 0.22) * 0.8 + driftThickness;
          ctx.lineTo(x, 15 - bump);
        }
        ctx.lineTo(96, 15);
        ctx.closePath();
        ctx.fill();
      }
      if (!shedding) {
        driftThickness += 0.0045;
        if (driftThickness >= 3.4) {
          shedding = true;
          for (let k = 0; k < 7; k++) {
            chunks.push({ x: 22 + k * 11, y: 14, vy: 0.35 + Math.random() * 0.35, r: 1.8 + Math.random() * 1.2, a: 0.92 });
          }
        }
      } else {
        driftThickness = Math.max(0, driftThickness - 0.05);
        if (driftThickness <= 0.1 && chunks.length === 0) shedding = false;
      }
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        c.y += c.vy;
        c.a -= 0.025;
        if (c.a <= 0.02 || c.y > H) { chunks.splice(i, 1); continue; }
        ctx.fillStyle = `rgba(248, 250, 252, ${c.a.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fill();
      }
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.12) * 0.12;
        if (f.y > H) { f.y = -2; f.x = 6 + Math.random() * (W - 12); }
        ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  // === V2.3 Comanda Comboboxes (01 — Nome, sem colchetes, busca inline), Desconto Travado, Split Checkbox, Fiado Auto-Cobrança, Neve 3D no Badge/Barber & Rodapé Instalar ===
  function populateV23Datalists() {
    const activeBarbers = state.barbers.filter((b) => b.active);
    if ($('barberDatalist')) {
      $('barberDatalist').innerHTML =
        activeBarbers.map((b, i) => `<option value="${String(b.barber_code || (i + 1)).padStart(2, '0')} — ${esc(b.name)}"></option>`).join('') +
        '<option value="Outros — Barbeiro avulso"></option>';
    }
    if ($('saleBarberSearch') && !$('saleBarberSearch').value && activeBarbers[0]) {
      const b0 = activeBarbers[0];
      $('saleBarberSearch').value = `${String(b0.barber_code || '01').padStart(2, '0')} — ${b0.name}`;
      if ($('saleBarberSelect')) $('saleBarberSelect').value = String(b0.id);
    }
    if ($('clientDatalist')) {
      $('clientDatalist').innerHTML =
        '<option value="Cliente Avulso (sem cadastro)"></option>' +
        state.clients.map((c, i) => `<option value="${String(i + 1).padStart(2, '0')} — ${esc(c.name)}"></option>`).join('');
    }
    if ($('serviceDatalist')) {
      $('serviceDatalist').innerHTML =
        '<option value="Outros — Digitar serviço personalizado"></option>' +
        state.services.map((s) => `<option value="${String(s.code_num).padStart(2, '0')} — ${esc(s.name)} (${fmtMoney(s.price_cents)})"></option>`).join('');
    }
    if ($('productDatalist')) {
      const prods = state.stock.filter((p) => p.qty > 0);
      $('productDatalist').innerHTML =
        '<option value="Outros — Digitar produto personalizado"></option>' +
        prods.map((p, i) => `<option value="${String(i + 1).padStart(2, '0')} — ${esc(p.name)} (${fmtMoney(p.sale_cents)})"></option>`).join('');
    }
  }

  // Barber inline search -> matches by number or initials, locks/unlocks custom input
  $('saleBarberSearch')?.addEventListener('input', () => {
    const v = ($('saleBarberSearch').value || '').trim();
    const low = v.toLowerCase();
    const isOther = low.startsWith('outros');
    const bInp = $('saleBarberCode');
    if (isOther) {
      if ($('saleBarberSelect')) $('saleBarberSelect').value = '__outros__';
      if (bInp) { bInp.disabled = false; bInp.value = ''; bInp.placeholder = 'Digite o nome/código do barbeiro'; }
      return;
    }
    const activeBarbers = state.barbers.filter((b) => b.active);
    const match = activeBarbers.find((b, i) => {
      const num = String(b.barber_code || (i + 1)).padStart(2, '0');
      const full = `${num} — ${b.name}`.toLowerCase();
      return full === low || num === low || String(Number(num)) === low || b.name.toLowerCase().startsWith(low);
    });
    if (match) {
      if ($('saleBarberSelect')) $('saleBarberSelect').value = String(match.id);
      if (bInp) { bInp.disabled = true; bInp.value = match.name; }
    }
  });

  // Client inline search -> starts blank; Avulso unlocks right input; numbered client locks right input
  $('saleClientSearch')?.addEventListener('input', () => {
    const v = ($('saleClientSearch').value || '').trim();
    const low = v.toLowerCase();
    const cInp = $('saleClientLabel');
    if (!v || low.startsWith('cliente avulso') || low === 'avulso') {
      if ($('saleClientSelect')) $('saleClientSelect').value = '';
      if (cInp) { cInp.disabled = false; cInp.placeholder = 'Digite o nome do cliente (opcional)'; }
      return;
    }
    const match = state.clients.find((c, i) => {
      const num = String(i + 1).padStart(2, '0');
      const full = `${num} — ${c.name}`.toLowerCase();
      return full === low || num === low || String(i + 1) === low || c.name.toLowerCase() === low;
    });
    if (match) {
      if ($('saleClientSelect')) $('saleClientSelect').value = String(match.id);
      if (cInp) { cInp.disabled = true; cInp.value = match.name; }
    }
  });

  // Services & Products inline searchable combobox -> selecting adds directly to Cart!
  function tryAddServiceFromCombo() {
    const v = ($('serviceComboInput')?.value || '').trim();
    if (!v) return;
    if (v.toLowerCase().startsWith('outros')) {
      $('customServiceRow')?.classList.remove('hidden');
      $('customSvcName')?.focus();
      $('serviceComboInput').value = '';
      return;
    }
    const low = v.toLowerCase();
    const s = state.services.find((x) => {
      const full = `${String(x.code_num).padStart(2, '0')} — ${x.name} (${fmtMoney(x.price_cents)})`.toLowerCase();
      return full === low || x.name.toLowerCase() === low || String(x.code_num) === low || String(x.code_num).padStart(2, '0') === low;
    });
    if (s) {
      addToCart({ item_type: 'service', ref_id: s.id, name: s.name, unit_cents: s.price_cents, code_num: s.code_num });
      $('serviceComboInput').value = '';
    }
  }
  function tryAddProductFromCombo() {
    const v = ($('productComboInput')?.value || '').trim();
    if (!v) return;
    if (v.toLowerCase().startsWith('outros')) {
      $('customProductRow')?.classList.remove('hidden');
      $('customProdName')?.focus();
      $('productComboInput').value = '';
      return;
    }
    const low = v.toLowerCase();
    const prods = state.stock.filter((p) => p.qty > 0);
    const p = prods.find((x, i) => {
      const full = `${String(i + 1).padStart(2, '0')} — ${x.name} (${fmtMoney(x.sale_cents)})`.toLowerCase();
      return full === low || x.name.toLowerCase() === low || String(i + 1) === low || String(i + 1).padStart(2, '0') === low;
    });
    if (p) {
      addToCart({ item_type: 'product', ref_id: p.id, name: p.name, unit_cents: p.sale_cents });
      $('productComboInput').value = '';
    }
  }
  $('serviceComboInput')?.addEventListener('change', tryAddServiceFromCombo);
  $('btnAddServiceDrop')?.addEventListener('click', tryAddServiceFromCombo);
  $('productComboInput')?.addEventListener('change', tryAddProductFromCombo);
  $('btnAddProductDrop')?.addEventListener('click', tryAddProductFromCombo);

  // Strict Logical Discount Clamping + Hide Input when "Sem desconto"
  function syncDiscountVisibilityAndClamp() {
    const dtype = $('discountType')?.value || 'none';
    const isNone = dtype === 'none';
    $('discountValWrap')?.classList.toggle('hidden', isNone);
    $('discountScope')?.classList.toggle('hidden', isNone);
    const valInp = $('discountValue');
    if (valInp && !isNone) {
      const rawTotal = state.cart.reduce((acc, it) => acc + it.unit_cents * it.qty, 0);
      let num = Number(valInp.value || 0);
      if (!Number.isFinite(num) || num < 0) num = 0;
      if (dtype === 'percent') {
        valInp.max = '100';
        if (num > 100) { num = 100; valInp.value = '100'; }
      } else {
        const maxReais = rawTotal / 100;
        valInp.max = maxReais.toFixed(2);
        if (num > maxReais) { num = maxReais; valInp.value = maxReais.toFixed(2); }
      }
    } else if (valInp && isNone) {
      valInp.value = '0';
    }
    const { finalTotal } = computeCartDiscountedTotal();
    if ($('chkSplitPay')?.checked) {
      const p1 = Math.min(finalTotal, Math.max(0, Math.round(Number($('splitPay1Amt')?.value || 0) * 100)));
      const rem = Math.max(0, finalTotal - p1);
      const m2 = $('splitPay2Method')?.options[$('splitPay2Method').selectedIndex]?.text || '2ª forma';
      if ($('splitPayRemainderBadge')) $('splitPayRemainderBadge').textContent = `Restante em ${m2}: ${fmtMoney(rem)}`;
    }
  }
  ['discountType', 'discountValue', 'discountScope', 'splitPay1Amt', 'splitPay2Method'].forEach((id) => {
    $(id)?.addEventListener('input', syncDiscountVisibilityAndClamp);
    $(id)?.addEventListener('change', syncDiscountVisibilityAndClamp);
  });

  // Clean Green Checkbox Split Payment + X Close
  $('chkSplitPay')?.addEventListener('change', () => {
    $('splitPayRow')?.classList.toggle('hidden', !$('chkSplitPay').checked);
    syncDiscountVisibilityAndClamp();
  });
  $('btnCloseSplitPay')?.addEventListener('click', () => {
    if ($('chkSplitPay')) $('chkSplitPay').checked = false;
    $('splitPayRow')?.classList.add('hidden');
  });

  // Fiado Automatic Billing Box + Clean Fiado Mode (v3.2.5)
  function syncFiadoBox() {
    const isFiado = $('salePayStatus')?.value === 'pendente';
    $('fiadoBillingBox')?.classList.toggle('hidden', !isFiado);
    const isAuto = $('fiadoAutoRemind')?.value === 'yes';
    $('fiadoChannelWrap')?.classList.toggle('hidden', !isAuto);
    $('fiadoScheduleWrap')?.classList.toggle('hidden', !isAuto);

    // 1) In Fiado mode: hide split payment & uncheck it; hide Gerar Pix da Comanda
    const splitToggleRow = document.querySelector('.split-toggle-row');
    if (splitToggleRow) splitToggleRow.classList.toggle('hidden', isFiado);
    if (isFiado) {
      if ($('chkSplitPay')) $('chkSplitPay').checked = false;
      $('splitPayRow')?.classList.add('hidden');
      $('cartPixBox')?.classList.add('hidden');
    }
    $('btnCartPix')?.classList.toggle('hidden', isFiado);

    // 2) In Fiado mode: restrict Forma de Pagamento to Pix, Dinheiro, Outros (no Debit/Credit Card)
    const methodSel = $('salePayMethod');
    if (methodSel) {
      Array.from(methodSel.options).forEach((opt) => {
        if (opt.value === 'cartao_debito' || opt.value === 'cartao_credito') {
          opt.hidden = isFiado;
          opt.disabled = isFiado;
        }
      });
      if (isFiado && (methodSel.value === 'cartao_debito' || methodSel.value === 'cartao_credito')) {
        methodSel.value = 'pix';
      }
    }

    // 3) Highlight Detalhe Pagamento when Outros is selected
    const payNotes = $('salePayNotes');
    if (payNotes) {
      const isOutros = methodSel?.value === 'outros';
      payNotes.classList.toggle('fiado-outros-highlight', isFiado && isOutros);
      payNotes.placeholder = (isFiado && isOutros)
        ? 'Descreva como será pago (ex: vale, permuta, combinado)...'
        : 'Ex: Vale, permuta...';
    }
  }
  $('salePayStatus')?.addEventListener('change', syncFiadoBox);
  $('fiadoAutoRemind')?.addEventListener('change', syncFiadoBox);
  $('salePayMethod')?.addEventListener('change', syncFiadoBox);

  // Format exact Date/Time (DD/MM/AAAA HH:mm) on Sales List items
  const salesListObs = new MutationObserver(() => {
    if (!state.sales || !state.sales.length) return;
    document.querySelectorAll('#salesList .list-item .item-meta').forEach((el, idx) => {
      const s = state.sales[idx];
      if (!s || el.dataset.hasDate) return;
      el.dataset.hasDate = '1';
      if (s.created_at) {
        const dt = new Date(s.created_at);
        if (!Number.isNaN(dt.getTime())) {
          const pad = (n) => String(n).padStart(2, '0');
          const dStr = `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
          el.textContent = `${dStr} · ${el.textContent}`;
        }
      }
    });
  });
  if ($('salesList')) salesListObs.observe($('salesList'), { childList: true });

  // Footer Install App Modal (Desktop + WhatsApp Mobile Link)
  $('btnOpenInstallModal')?.addEventListener('click', () => openModal('modalInstallApp'));
  $('btnModalInstallDesktop')?.addEventListener('click', () => {
    if ($('btnInstallPwa') && !$('btnInstallPwa').classList.contains('hidden')) $('btnInstallPwa').click();
    else showToast('Clique no ícone de instalar na barra de endereço do navegador (ou menu → Instalar UltraBarber).');
  });
  $('btnSendInstallWa')?.addEventListener('click', () => {
    const phone = ($('installWaPhone')?.value || '').replace(/\D/g, '');
    if (phone.length < 10) return showToast('Informe um WhatsApp válido com DDD.');
    const link = window.location.origin;
    const text = encodeURIComponent(`Acesse e instale o UltraBarber no seu celular: ${link}`);
    window.open(`https://wa.me/55${phone}?text=${text}`, '_blank', 'noopener');
  });

  // Grounded 3D Snow Physics directly on top of "Barber" + Badge pill, shedding piece-by-piece from left & right!
  function initGroundedSnowV23() {
    const cv = $('ubSnowCanvas');
    if (!cv || cv.classList.contains('hidden')) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const cols = 38;
    const heights = new Float32Array(cols);
    const chunks = [];
    const flakes = Array.from({ length: 24 }, (_, i) => ({
      x: 4 + (i * 5.8) % (W - 8),
      y: Math.random() * 18,
      r: 0.75 + (i % 3) * 0.35,
      vy: 0.14 + (i % 4) * 0.045
    }));
    const surfaceY = 20; // exact top edge of Barber letters + PRO MASTER/FREE pill
    function loop() {
      ctx.clearRect(0, 0, W, H);
      // Draw 3D shaded snow cap resting directly on surfaceY
      let maxH = 0;
      for (let i = 0; i < cols; i++) if (heights[i] > maxH) maxH = heights[i];
      if (maxH > 0.25) {
        const g = ctx.createLinearGradient(0, surfaceY - 5, 0, surfaceY + 1);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.7, '#e2e8f0');
        g.addColorStop(1, '#94a3b8');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(8, surfaceY);
        for (let i = 0; i < cols; i++) {
          const x = 8 + (i / (cols - 1)) * (W - 18);
          ctx.lineTo(x, surfaceY - heights[i]);
        }
        ctx.lineTo(W - 10, surfaceY);
        ctx.closePath();
        ctx.fill();
      }
      // Falling snowflakes land on surface and add to exact column height
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.16) * 0.1;
        if (f.y >= surfaceY - 1) {
          const ci = Math.min(cols - 1, Math.max(0, Math.floor(((f.x - 8) / (W - 18)) * cols)));
          heights[ci] = Math.min(4.6, heights[ci] + 0.18);
          // Smooth neighboring columns for realistic 3D mound
          if (ci > 0) heights[ci - 1] = Math.min(4.6, heights[ci - 1] + 0.06);
          if (ci < cols - 1) heights[ci + 1] = Math.min(4.6, heights[ci + 1] + 0.06);
          // When a mound grows thick enough, break off small pieces on left/right!
          if (heights[ci] >= 3.6) {
            heights[ci] *= 0.42;
            chunks.push({ x: f.x, y: surfaceY, vx: (Math.random() - 0.5) * 0.35, vy: 0.32 + Math.random() * 0.28, r: 1.4 + Math.random() * 0.9, a: 0.92 });
          }
          f.y = -2;
          f.x = 8 + Math.random() * (W - 18);
        }
        ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Falling snow chunks dissolve softly
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        c.x += c.vx; c.y += c.vy; c.a -= 0.028;
        if (c.a <= 0.02 || c.y > H) { chunks.splice(i, 1); continue; }
        ctx.fillStyle = `rgba(241, 245, 249, ${c.a.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  const v23DataObs = new MutationObserver(() => populateV23Datalists());
  if ($('saleBarberSelect')) v23DataObs.observe($('saleBarberSelect'), { childList: true });

  // === V2.4 Custom Dark Comboboxes (zero white balloons, click toggles all, 1-press clear on registered items),
  //     Split Pay 1st-method label + decimal parser, Per-Letter 3D Snow & Verified 4-5★ Reviews Strip ===
  function parseMoneyInput(val) {
    const clean = String(val || '').replace(/[^\d.,]/g, '').replace(',', '.');
    const n = parseFloat(clean);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }

  function closeAllComboMenus(exceptId = '') {
    document.querySelectorAll('.ub-combo-menu').forEach((m) => {
      if (m.id !== exceptId) m.classList.add('hidden');
    });
  }

  function getComboItems(kind) {
    if (kind === 'barber') {
      const list = state.barbers.filter((b) => b.active).map((b, i) => ({
        id: String(b.id),
        num: String(i + 1).padStart(2, '0'),
        label: `${String(i + 1).padStart(2, '0')} — ${b.name}`,
        sub: `${b.commission_pct}%`,
        raw: b
      }));
      list.push({ id: '__outros__', num: '', label: 'Outros — Barbeiro avulso', sub: 'Digitar' });
      return list;
    }
    if (kind === 'client') {
      const list = [{ id: '__avulso__', num: '', label: 'Cliente Avulso (sem cadastro)', sub: 'Opcional' }];
      state.clients.forEach((c, i) => {
        list.push({ id: String(c.id), num: String(i + 1).padStart(2, '0'), label: `${String(i + 1).padStart(2, '0')} — ${c.name}`, sub: c.phone || '', raw: c });
      });
      return list;
    }
    if (kind === 'service') {
      const list = [{ id: '__outros__', num: '', label: 'Outros — Digitar serviço personalizado', sub: '+ Novo' }];
      state.services.forEach((s, i) => {
        list.push({ id: String(s.id), num: String(i + 1).padStart(2, '0'), label: `${String(i + 1).padStart(2, '0')} — ${s.name}`, sub: fmtMoney(s.price_cents), raw: s });
      });
      return list;
    }
    // product (auto-renumbered 01..N dynamically so deletions renumber cleanly!)
    const list = [{ id: '__outros__', num: '', label: 'Outros — Digitar produto personalizado', sub: '+ Novo' }];
    state.stock.filter((p) => p.qty > 0).forEach((p, i) => {
      list.push({ id: String(p.id), num: String(i + 1).padStart(2, '0'), label: `${String(i + 1).padStart(2, '0')} — ${p.name}`, sub: `${fmtMoney(p.sale_cents)} (${p.qty})`, raw: p });
    });
    return list;
  }

  function renderComboMenu(kind, filterText = '') {
    const menuId = { barber: 'comboMenuBarber', client: 'comboMenuClient', service: 'comboMenuService', product: 'comboMenuProduct' }[kind];
    const menu = $(menuId);
    if (!menu) return;
    const q = filterText.trim().toLowerCase();
    const items = getComboItems(kind).filter((it) => {
      if (!q) return true;
      return it.label.toLowerCase().includes(q) || it.num === q || (it.num && String(Number(it.num)) === q);
    });
    menu.innerHTML = items.length
      ? items.map((it) => `<button type="button" class="ub-combo-opt" data-combo-pick="${kind}" data-pick-id="${esc(it.id)}" data-pick-label="${esc(it.label)}"><span>${esc(it.label)}</span><small>${esc(it.sub)}</small></button>`).join('')
      : '<div class="ub-combo-opt" style="opacity:.6;cursor:default;">Nenhum item encontrado</div>';
  }

  function bindCustomCombo(kind, inputId, menuId) {
    const inp = $(inputId);
    const menu = $(menuId);
    if (!inp || !menu) return;
    inp.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = !menu.classList.contains('hidden');
      closeAllComboMenus();
      if (!wasOpen) {
        renderComboMenu(kind, ''); // Always show ALL options on click!
        menu.classList.remove('hidden');
      }
    });
    inp.addEventListener('keydown', (e) => {
      // 1-press Backspace/Delete clears a locked registered selection completely!
      if ((e.key === 'Backspace' || e.key === 'Delete') && inp.dataset.lockedSelection === '1') {
        e.preventDefault();
        inp.value = '';
        inp.dataset.lockedSelection = '0';
        if (kind === 'barber') { if ($('saleBarberSelect')) $('saleBarberSelect').value = ''; if ($('saleBarberCode')) { $('saleBarberCode').value = ''; $('saleBarberCode').disabled = true; } }
        if (kind === 'client') { if ($('saleClientSelect')) $('saleClientSelect').value = ''; if ($('saleClientLabel')) { $('saleClientLabel').value = ''; $('saleClientLabel').disabled = true; } }
        renderComboMenu(kind, '');
        menu.classList.remove('hidden');
      }
    });
    inp.addEventListener('input', () => {
      inp.dataset.lockedSelection = '0';
      renderComboMenu(kind, inp.value);
      menu.classList.remove('hidden');
    });
  }

  bindCustomCombo('barber', 'saleBarberSearch', 'comboMenuBarber');
  bindCustomCombo('client', 'saleClientSearch', 'comboMenuClient');
  bindCustomCombo('service', 'serviceComboInput', 'comboMenuService');
  bindCustomCombo('product', 'productComboInput', 'comboMenuProduct');

  document.querySelectorAll('[data-combo-toggle]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const kind = btn.getAttribute('data-combo-toggle');
      const menuId = { barber: 'comboMenuBarber', client: 'comboMenuClient', service: 'comboMenuService', product: 'comboMenuProduct' }[kind];
      const menu = $(menuId);
      if (!menu) return;
      const wasOpen = !menu.classList.contains('hidden');
      closeAllComboMenus();
      if (!wasOpen) {
        renderComboMenu(kind, '');
        menu.classList.remove('hidden');
      }
    });
  });

  document.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-combo-pick]');
    if (pick) {
      const kind = pick.getAttribute('data-combo-pick');
      const id = pick.getAttribute('data-pick-id');
      const label = pick.getAttribute('data-pick-label');
      closeAllComboMenus();
      if (kind === 'barber') {
        const inp = $('saleBarberSearch');
        if (id === '__outros__') {
          if (inp) { inp.value = 'Outros — Barbeiro avulso'; inp.dataset.lockedSelection = '1'; }
          if ($('saleBarberSelect')) $('saleBarberSelect').value = '__outros__';
          if ($('saleBarberCode')) { $('saleBarberCode').disabled = false; $('saleBarberCode').value = ''; $('saleBarberCode').focus(); }
        } else {
          if (inp) { inp.value = label; inp.dataset.lockedSelection = '1'; }
          if ($('saleBarberSelect')) $('saleBarberSelect').value = id;
          const b = state.barbers.find((x) => String(x.id) === id);
          if ($('saleBarberCode')) { $('saleBarberCode').disabled = true; $('saleBarberCode').value = b ? b.name : ''; }
        }
      } else if (kind === 'client') {
        const inp = $('saleClientSearch');
        if (id === '__avulso__') {
          if (inp) { inp.value = 'Cliente Avulso'; inp.dataset.lockedSelection = '1'; }
          if ($('saleClientSelect')) $('saleClientSelect').value = '';
          if ($('saleClientLabel')) { $('saleClientLabel').disabled = false; $('saleClientLabel').value = ''; $('saleClientLabel').focus(); }
        } else {
          if (inp) { inp.value = label; inp.dataset.lockedSelection = '1'; }
          if ($('saleClientSelect')) $('saleClientSelect').value = id;
          const c = state.clients.find((x) => String(x.id) === id);
          if ($('saleClientLabel')) { $('saleClientLabel').disabled = true; $('saleClientLabel').value = c ? c.name : ''; }
        }
      } else if (kind === 'service') {
        if ($('serviceComboInput')) $('serviceComboInput').value = '';
        if (id === '__outros__') {
          $('customServiceRow')?.classList.remove('hidden');
          $('customSvcName')?.focus();
        } else {
          const s = state.services.find((x) => String(x.id) === id);
          if (s) addToCart({ item_type: 'service', ref_id: s.id, name: s.name, unit_cents: s.price_cents, code_num: s.code_num });
        }
      } else if (kind === 'product') {
        if ($('productComboInput')) $('productComboInput').value = '';
        if (id === '__outros__') {
          $('customProductRow')?.classList.remove('hidden');
          $('customProdName')?.focus();
        } else {
          const p = state.stock.find((x) => String(x.id) === id);
          if (p) addToCart({ item_type: 'product', ref_id: p.id, name: p.name, unit_cents: p.sale_cents });
        }
      }
      return;
    }
    if (!e.target.closest('.ub-combo')) closeAllComboMenus();
  });

  // Sync 1st Payment Method label inside Split Payment + parse decimal cleanly (no spinner arrows!)
  function syncSplitPayLabelsAndRemainder() {
    const m1Txt = $('salePayMethod')?.options[$('salePayMethod').selectedIndex]?.text || 'Pix';
    if ($('splitPay1Label')) $('splitPay1Label').textContent = `Valor em ${m1Txt} (1ª forma · R$)`;
    const { finalTotal } = computeCartDiscountedTotal();
    if ($('chkSplitPay')?.checked) {
      const p1 = Math.min(finalTotal, parseMoneyInput($('splitPay1Amt')?.value));
      const rem = Math.max(0, finalTotal - p1);
      const m2Txt = $('splitPay2Method')?.options[$('splitPay2Method').selectedIndex]?.text || '2ª forma';
      if ($('splitPayRemainderBadge')) $('splitPayRemainderBadge').textContent = `Restante em ${m2Txt}: ${fmtMoney(rem)}`;
    }
  }
  ['salePayMethod', 'splitPay1Amt', 'splitPay2Method', 'discountType', 'discountValue'].forEach((id) => {
    $(id)?.addEventListener('input', syncSplitPayLabelsAndRemainder);
    $(id)?.addEventListener('change', syncSplitPayLabelsAndRemainder);
  });

  // Verified 4-5★ Reviews Strip
  async function loadVerifiedReviewsStrip() {
    try {
      const res = await api('/api/feedback/public');
      const card = $('verifiedReviewsCard');
      const track = $('verifiedReviewsTrack');
      if (!card || !track) return;
      const rows = (res.reviews || []).filter((r) => r.rating >= 4);
      if (!rows.length) { card.classList.add('hidden'); return; }
      card.classList.remove('hidden');
      track.innerHTML = rows.map((r, i) => {
        const stars = '★'.repeat(Math.min(5, Number(r.rating || 5)));
        return `<div class="review-chip"><div class="review-chip-top"><strong>Cliente Verificado #${i + 1} · UltraBarber</strong><span>${stars}</span></div><p>${esc(r.positives)}</p></div>`;
      }).join('');
    } catch {}
  }

  // Per-Letter 3D Snow Physics (distinct heights for B-a-r-b-e-r + badge, NO flat straight line, flakes pass behind & in front!)
  function initPerLetterSnowV24() {
    const cv = $('ubSnowCanvas');
    if (!cv || cv.classList.contains('hidden')) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    // Individual letter top zones: B (tall), a, r, b (tall), e, r, and Badge pill
    const ledges = [
      { x1: 12, x2: 24, y: 14, h: 0 }, // B
      { x1: 26, x2: 36, y: 19, h: 0 }, // a
      { x1: 38, x2: 46, y: 19, h: 0 }, // r
      { x1: 48, x2: 59, y: 14, h: 0 }, // b
      { x1: 61, x2: 71, y: 19, h: 0 }, // e
      { x1: 73, x2: 82, y: 19, h: 0 }, // r
      { x1: 92, x2: 148, y: 16, h: 0 } // PRO MASTER / FREE badge
    ];
    const chunks = [];
    const flakes = Array.from({ length: 28 }, (_, i) => ({
      x: 4 + (i * 6.5) % (W - 8),
      y: Math.random() * H,
      r: 0.7 + (i % 3) * 0.35,
      vy: 0.13 + (i % 4) * 0.045,
      layer: i % 3 === 0 ? 'pass' : 'land' // 1/3 pass in front/behind letters, 2/3 land on individual letters
    }));
    function tickV24() {
      ctx.clearRect(0, 0, W, H);
      // Draw individual organic snow caps perched on each letter/badge ledge
      for (const L of ledges) {
        if (L.h > 0.25) {
          const g = ctx.createLinearGradient(0, L.y - L.h - 1, 0, L.y + 1);
          g.addColorStop(0, '#ffffff');
          g.addColorStop(1, '#cbd5e1');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(L.x1, L.y);
          ctx.quadraticCurveTo((L.x1 + L.x2) / 2, L.y - L.h * 1.45, L.x2, L.y);
          ctx.closePath();
          ctx.fill();
        }
      }
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.15) * 0.12;
        if (f.layer === 'land') {
          const hit = ledges.find((L) => f.x >= L.x1 && f.x <= L.x2 && f.y >= L.y - L.h && f.y <= L.y + 2);
          if (hit) {
            hit.h = Math.min(4.2, hit.h + 0.16);
            if (hit.h >= 3.2) {
              hit.h *= 0.45;
              const side = Math.random() < 0.5 ? hit.x1 : hit.x2;
              chunks.push({ x: side, y: hit.y, vx: (Math.random() - 0.5) * 0.4, vy: 0.28 + Math.random() * 0.25, r: 1.3 + Math.random() * 0.7, a: 0.9 });
            }
            f.y = -2;
            f.x = 6 + Math.random() * (W - 12);
          }
        }
        if (f.y > H) { f.y = -2; f.x = 6 + Math.random() * (W - 12); }
        ctx.fillStyle = f.layer === 'pass' ? 'rgba(226, 232, 240, 0.55)' : 'rgba(248, 250, 252, 0.9)';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        c.x += c.vx; c.y += c.vy; c.a -= 0.025;
        if (c.a <= 0.02 || c.y > H) { chunks.splice(i, 1); continue; }
        ctx.fillStyle = `rgba(248, 250, 252, ${c.a.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(tickV24);
    }
    requestAnimationFrame(tickV24);
  }

  // === V2.5: Clean Discount (no 010, Apply button), Conditional Fiado WhatsApp, Sale Receipt Modal (Print/WhatsApp/Email),
  //     Pixel-Accurate Slow Snow on Barber+Badge, Right->Left Reviews Marquee & Agenda Multi-Service + Monthly Calendar ===
  $('discountValue')?.addEventListener('input', () => {
    const inp = $('discountValue');
    let raw = String(inp.value || '').replace(/[^\d.,]/g, '').replace(',', '.');
    raw = raw.replace(/^0+(?=\d)/, ''); // 010 -> 10
    if (inp.value !== raw) inp.value = raw;
    syncDiscountVisibilityAndClamp();
  });
  $('btnConfirmDiscount')?.addEventListener('click', () => {
    syncDiscountVisibilityAndClamp();
    const { discCents, finalTotal } = computeCartDiscountedTotal();
    showToast(discCents > 0 ? `✓ Desconto de ${fmtMoney(discCents)} aplicado! Total: ${fmtMoney(finalTotal)}` : 'Nenhum desconto aplicado.');
  });

  // Conditional Fiado WhatsApp input ONLY when client has no saved phone
  function syncFiadoPhoneVisibility() {
    const isFiado = $('salePayStatus')?.value === 'pendente';
    const isAuto = $('fiadoAutoRemind')?.value === 'yes';
    const isWa = ($('fiadoChannel')?.value || 'whatsapp') === 'whatsapp';
    const cid = $('saleClientSelect')?.value;
    const cli = cid ? state.clients.find((c) => String(c.id) === String(cid)) : null;
    const hasPhone = Boolean(cli && String(cli.phone || '').replace(/\D/g, '').length >= 8);
    $('fiadoPhoneWrap')?.classList.toggle('hidden', !(isFiado && isAuto && isWa && !hasPhone));
  }
  ['salePayStatus', 'fiadoAutoRemind', 'fiadoChannel', 'saleClientSelect'].forEach((id) => {
    $(id)?.addEventListener('change', syncFiadoPhoneVisibility);
  });

  // Add "🧾 Comprovante" button to every sale in Últimas Vendas (Print + WhatsApp + Email)
  const receiptBtnObs = new MutationObserver(() => {
    if (!state.sales || !state.sales.length) return;
    document.querySelectorAll('#salesList .list-item').forEach((row, idx) => {
      const s = state.sales[idx];
      const acts = row.querySelector('.item-actions');
      if (!s || !acts || acts.querySelector('[data-sale-receipt]')) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-sm';
      b.dataset.saleReceipt = String(s.id);
      b.textContent = 'Comprovante';
      acts.prepend(b);
    });
  });
  if ($('salesList')) receiptBtnObs.observe($('salesList'), { childList: true });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sale-receipt]');
    if (!btn) return;
    const s = state.sales.find((x) => String(x.id) === btn.dataset.saleReceipt);
    if (!s) return;
    const dt = s.created_at ? new Date(s.created_at).toLocaleString(window.UBMundo.local()) : '';
    const itemsHtml = (s.items || []).map((i) => `<li>${i.qty}x ${esc(i.name)} — <strong>${fmtMoney(i.subtotal_cents)}</strong></li>`).join('');
    const waMsg = encodeURIComponent(`Comprovante ${state.settings?.shop_name || 'UltraBarber'} #${s.id}\nData: ${dt}\nCliente: ${s.client_label}\nTotal: ${fmtMoney(s.total_cents)} (${s.payment_status.toUpperCase()} · ${s.payment_method.toUpperCase()})`);
    const digits = String(s.client_phone || '').replace(/\D/g, '');
    const waHref = digits ? `https://wa.me/55${digits}?text=${waMsg}` : `https://wa.me/?text=${waMsg}`;
    const mailHref = `mailto:?subject=${encodeURIComponent('Comprovante UltraBarber #' + s.id)}&body=${waMsg}`;
    $('detailModalTitle').textContent = `Comprovante da Venda #${s.id}`;
    $('detailModalBody').innerHTML = `
      <div style="font-size:0.86rem;line-height:1.6;">
        <div><strong>Barbearia:</strong> ${esc(state.settings?.shop_name || 'UltraBarber')}</div>
        <div><strong>Data/Hora:</strong> ${esc(dt)}</div>
        <div><strong>Cliente:</strong> ${esc(s.client_label)}</div>
        <div><strong>Barbeiro:</strong> ${esc(s.barber_name)}</div>
        <div><strong>Situação:</strong> ${esc(s.payment_status.toUpperCase())} · <strong>Forma:</strong> ${esc(s.payment_method.toUpperCase())}</div>
        ${s.payment_notes ? `<div><strong>Detalhes:</strong> ${esc(s.payment_notes)}</div>` : ''}
        <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;">
        <ul style="padding-left:18px;margin:4px 0 8px;">${itemsHtml}</ul>
        <div style="font-size:1.1rem;font-weight:900;color:var(--gold);">Total: ${fmtMoney(s.total_cents)}</div>
        <div class="no-print" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
          <a href="${waHref}" target="_blank" rel="noopener" class="btn btn-sm btn-ok">Enviar via WhatsApp</a>
          <a href="${mailHref}" class="btn btn-sm">Enviar por E-mail</a>
        </div>
      </div>`;
    openModal('modalDetail');
  });

  // Agenda Multi-Service + Estimated Duration
  const apptExtraSvcs = [];
  function renderApptExtraSvcs() {
    const box = $('apptExtraServicesBox');
    if (!box) return;
    if (!apptExtraSvcs.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    const mainSvc = state.services.find((s) => String(s.id) === String($('apptService')?.value));
    const all = (mainSvc ? [mainSvc] : []).concat(apptExtraSvcs);
    const totCents = all.reduce((a, s) => a + (s.price_cents || 0), 0);
    const totMin = all.reduce((a, s) => a + (s.duration_min || 30), 0);
    box.innerHTML = apptExtraSvcs.map((s, i) => `<span class="appt-svc-chip">+ ${esc(s.name)} (${s.duration_min || 30} min)<button type="button" data-rm-extra-svc="${i}">✕</button></span>`).join('') +
      `<strong style="margin-left:auto;color:var(--gold);">Total: ${fmtMoney(totCents)} · ~${totMin} min</strong>`;
  }
  $('btnAddApptExtraSvc')?.addEventListener('click', () => {
    const s = state.services.find((x) => String(x.id) === String($('apptService')?.value));
    if (s) { apptExtraSvcs.push(s); renderApptExtraSvcs(); }
  });
  $('apptExtraServicesBox')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm-extra-svc]');
    if (b) { apptExtraSvcs.splice(Number(b.dataset.rmExtraSvc), 1); renderApptExtraSvcs(); }
  });
  $('apptForm')?.addEventListener('submit', () => {
    if (apptExtraSvcs.length && $('apptNotes')) {
      const extraTxt = 'Extras: ' + apptExtraSvcs.map((s) => s.name).join(' + ');
      if (!$('apptNotes').value.includes('Extras:')) $('apptNotes').value = ($('apptNotes').value ? $('apptNotes').value + ' | ' : '') + extraTxt;
      apptExtraSvcs.length = 0;
      setTimeout(renderApptExtraSvcs, 120);
    }
  }, true);

  // Prevent numeric-only block reason
  $('blockForm')?.addEventListener('submit', (e) => {
    const reason = ($('blockReason')?.value || '').trim();
    if (/^\d+$/.test(reason)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      showToast('Informe um motivo em texto (ex: Almoço, Folga), não apenas números.');
    }
  }, true);

  // Interactive Monthly Calendar (Verde = Livre, Vermelho = Lotado/Fechado, Neutro = Folga) + Available Time Slots
  let calYear = new Date().getFullYear(), calMonth = new Date().getMonth(), calSelectedISO = '';
  const closedDays = new Set(JSON.parse(localStorage.getItem('ub_closed_days') || '[]'));
  const workSlots = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00', '18:30', '19:00'];

  function getDynamicWorkSlots() {
    const openStr = (state.settings && state.settings.open_hour) || '09:00';
    const closeStr = (state.settings && state.settings.close_hour) || '20:00';
    const [oh, om] = openStr.split(':').map((x) => parseInt(x, 10) || 0);
    const [ch, cm] = closeStr.split(':').map((x) => parseInt(x, 10) || 0);
    const startM = oh * 60 + om;
    const endM = Math.max(startM + 60, ch * 60 + cm);
    const pad = (n) => String(n).padStart(2, '0');
    const out = [];
    for (let m = startM; m + 30 <= endM; m += 30) {
      out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
    }
    return out.length ? out : workSlots;
  }

  function renderMonthlyCalendar() {
    const grid = $('calGrid');
    const title = $('calMonthTitle');
    if (!grid || !title) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const curYear = now.getFullYear();
    const curMonth = now.getMonth();
    if (calYear < curYear || (calYear === curYear && calMonth < curMonth)) {
      calYear = curYear;
      calMonth = curMonth;
    }
    if ($('btnCalPrev')) {
      $('btnCalPrev').disabled = (calYear === curYear && calMonth === curMonth);
    }
    const monthsPt = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    title.textContent = `${monthsPt[calMonth]} ${calYear}`;
    const firstDow = new Date(calYear, calMonth, 1).getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const slotsForDay = getDynamicWorkSlots();
    const allAppts = state.allAppointments || state.appointments || [];
    let html = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
    for (let e = 0; e < firstDow; e++) html += '<div></div>';
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${calYear}-${pad(calMonth + 1)}-${pad(day)}`;
      const isPast = iso < todayIso;
      const dow = new Date(calYear, calMonth, day).getDay();
      const dayAppts = allAppts.filter((a) => String(a.scheduled_at || '').startsWith(iso) && a.status !== 'cancelado' && a.status !== 'concluido');
      const isClosed = closedDays.has(iso);
      const hasBookings = dayAppts.length > 0;
      const cls = isPast ? 'is-past' : (isClosed ? 'is-full' : (hasBookings ? 'is-free has-bookings' : 'is-free'));
      const sel = (!isPast && iso === calSelectedISO) ? ' is-selected' : '';
      const sub = isPast ? 'Passado' : (isClosed ? 'Fechado' : (hasBookings ? `🔥 ${dayAppts.length} marc.` : 'Livre'));
      html += `<button type="button" class="cal-day ${cls}${sel}" ${isPast ? 'disabled aria-disabled="true"' : `data-cal-day="${iso}"`}><span>${day}</span><small>${sub}</small></button>`;
    }
    grid.innerHTML = html;
  }

  function openCalendarDay(iso) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    if (!iso || iso < todayIso) {
      showToast('Datas retroativas não estão disponíveis para agendamento.');
      return;
    }
    calSelectedISO = iso;
    renderMonthlyCalendar();
    const panel = $('calDayPanel');
    const slotsEl = $('calSlotsGrid');
    if (!panel || !slotsEl) return;
    panel.classList.remove('hidden');
    const [y, m, d] = iso.split('-');
    const isClosed = closedDays.has(iso);
    const minAdvMin = Number((state.settings && state.settings.min_advance_min) ?? 30);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const isToday = iso === todayIso;
    const slotsForDay = getDynamicWorkSlots();
    const allAppts = state.allAppointments || state.appointments || [];
    $('calSelectedDayTitle').textContent = `Horários em ${d}/${m}/${y} ${isClosed ? '(Agenda Fechada)' : `(Antecedência mín. ${minAdvMin} min — clique num horário livre)`}`;
    const busySet = new Set(
      allAppts
        .filter((a) => String(a.scheduled_at || '').startsWith(iso) && a.status !== 'cancelado' && a.status !== 'concluido')
        .map((a) => String(a.scheduled_at).slice(11, 16))
    );
    if (isClosed) {
      slotsEl.innerHTML = '<span class="muted">Agenda fechada manualmente para este dia. Clique em "Fechar / Liberar Agenda do Dia" para reabrir.</span>';
      return;
    }
    const renderedSlots = slotsForDay.map((hm) => {
      const [hh, mm] = hm.split(':').map((x) => parseInt(x, 10) || 0);
      const slotMin = hh * 60 + mm;
      const isTooSoonOrPast = isToday && slotMin < (nowMin + minAdvMin);
      const busy = busySet.has(hm);
      if (busy) {
        return `<button type="button" class="slot-chip is-occupied" title="Horário ocupado — clique para ver quem marcou" data-view-busy-slot="${iso}T${hm}">✕ ${hm}</button>`;
      }
      return `<button type="button" class="slot-chip ${isTooSoonOrPast ? 'is-busy' : ''}" ${isTooSoonOrPast ? 'title="Horário já passou ou está abaixo da antecedência mínima" disabled' : `data-pick-slot="${iso}T${hm}"`}>${hm}</button>`;
    }).join('');
    slotsEl.innerHTML = renderedSlots;
    $('calSlotInfoBox')?.classList.add('hidden');
  }

  $('btnCalPrev')?.addEventListener('click', () => {
    const now = new Date();
    if (calYear === now.getFullYear() && calMonth === now.getMonth()) return;
    calMonth -= 1;
    if (calMonth < 0) { calMonth = 11; calYear -= 1; }
    renderMonthlyCalendar();
  });
  $('btnCalNext')?.addEventListener('click', () => { calMonth += 1; if (calMonth > 11) { calMonth = 0; calYear += 1; } renderMonthlyCalendar(); });
  $('calGrid')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cal-day]');
    if (b) openCalendarDay(b.dataset.calDay);
  });
  $('calSlotsGrid')?.addEventListener('click', (e) => {
    const busyBtn = e.target.closest('[data-view-busy-slot]');
    if (busyBtn) {
      const slotIso = busyBtn.dataset.viewBusySlot;
      const allAppts = state.allAppointments || state.appointments || [];
      const matches = allAppts.filter((a) => String(a.scheduled_at || '').startsWith(slotIso) && a.status !== 'cancelado' && a.status !== 'concluido');
      const box = $('calSlotInfoBox');
      if (box && matches.length) {
        box.innerHTML = matches.map((a) => {
          const phoneDigits = String(a.client_phone || '').replace(/\D/g, '');
          const waMsg = encodeURIComponent(`Olá ${a.client_name || a.client_label || ''}! Sobre seu horário marcado em ${slotIso.replace('T', ' às ')} (${a.service_name || 'Atendimento'}).`);
          const waHref = phoneDigits.length >= 10 ? `https://wa.me/${phoneDigits.startsWith('55') ? phoneDigits : '55' + phoneDigits}?text=${waMsg}` : '';
          return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:800;color:#fde68a;">📌 Marcação em ${esc(slotIso.replace('T', ' às '))}</div>
              <div style="font-size:0.86rem;margin-top:2px;"><strong>Cliente:</strong> ${esc(a.client_name || a.client_label || 'Cliente Avulso')} ${a.client_phone ? `· ${esc(a.client_phone)}` : ''}</div>
              <div class="muted" style="font-size:0.8rem;">Serviço: ${esc(a.service_name || 'Avulso')} · Barbeiro: ${esc(a.barber_name || '—')} · ${fmtMoney(a.price_cents || 0)}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${waHref ? `<a class="btn btn-sm btn-primary" href="${waHref}" target="_blank" rel="noopener">💬 Enviar WhatsApp</a>` : ''}
            </div>
          </div>`;
        }).join('<hr style="border-color:rgba(255,255,255,0.1);margin:8px 0;">');
        box.classList.remove('hidden');
      }
      return;
    }
    const b = e.target.closest('[data-pick-slot]');
    if (!b || !$('apptDateTime')) return;
    $('apptDateTime').value = b.dataset.pickSlot;
    $('apptForm')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast(`Horário ${b.dataset.pickSlot.replace('T', ' às ')} preenchido no agendamento!`);
  });
  $('btnToggleDayClosed')?.addEventListener('click', () => {
    if (!calSelectedISO) return;
    if (closedDays.has(calSelectedISO)) closedDays.delete(calSelectedISO);
    else closedDays.add(calSelectedISO);
    localStorage.setItem('ub_closed_days', JSON.stringify([...closedDays]));
    openCalendarDay(calSelectedISO);
  });

  // Pixel-Accurate Slow Snow directly measured from #ubBarberWordmark and #ubPlanBadge (ZERO floating past right edge!)
  function initExactBoundsSnowV25() {
    const cv = $('ubSnowCanvas');
    const word = $('ubBarberWordmark');
    const badge = $('ubPlanBadge');
    if (!cv || cv.classList.contains('hidden') || !word) return;
    const ctx = cv.getContext('2d');
    function computeLedges() {
      const cr = cv.getBoundingClientRect();
      const wr = word.getBoundingClientRect();
      const br = badge ? badge.getBoundingClientRect() : null;
      if (!cr.width || !wr.width) return [];
      const sx = cv.width / cr.width;
      const sy = cv.height / cr.height;
      const wx1 = Math.max(2, (wr.left - cr.left) * sx + 4);
      const wx2 = Math.min(cv.width - 4, (wr.right - cr.left) * sx - 2);
      const wy = Math.max(8, (wr.top - cr.top) * sy + 4);
      const out = [];
      const span = Math.max(10, wx2 - wx1);
      // 6 letter ledges strictly inside "Barber"
      for (let i = 0; i < 6; i++) {
        const lx1 = wx1 + (i / 6) * span;
        const lx2 = wx1 + ((i + 0.88) / 6) * span;
        out.push({ x1: lx1, x2: lx2, y: wy + (i === 0 || i === 3 ? 0 : 4), h: 0 });
      }
      if (br && br.width > 8) {
        const bx1 = Math.max(wx2 + 2, (br.left - cr.left) * sx + 2);
        const bx2 = Math.min(cv.width - 2, (br.right - cr.left) * sx - 2);
        const by = Math.max(8, (br.top - cr.top) * sy + 2);
        if (bx2 > bx1 + 4) out.push({ x1: bx1, x2: bx2, y: by, h: 0 });
      }
      return out;
    }
    let ledges = computeLedges();
    window.addEventListener('resize', () => { ledges = computeLedges(); });
    const chunks = [];
    const flakes = Array.from({ length: 18 }, (_, i) => ({
      x: 4 + (i * 8) % (cv.width - 8),
      y: Math.random() * cv.height,
      r: 0.7 + (i % 3) * 0.3,
      vy: 0.08 + (i % 4) * 0.025, // 3x slower, calm snowfall
      layer: i % 3 === 0 ? 'pass' : 'land'
    }));
    function frameV25() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      const maxX = ledges.length ? ledges[ledges.length - 1].x2 : cv.width - 6;
      for (const L of ledges) {
        if (L.h > 0.2) {
          const g = ctx.createLinearGradient(0, L.y - L.h - 1, 0, L.y + 1);
          g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#cbd5e1');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(L.x1, L.y);
          ctx.quadraticCurveTo((L.x1 + L.x2) / 2, L.y - L.h * 1.35, L.x2, L.y);
          ctx.closePath();
          ctx.fill();
        }
      }
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.14) * 0.08;
        if (f.layer === 'land') {
          const hit = ledges.find((L) => f.x >= L.x1 && f.x <= L.x2 && f.y >= L.y - L.h && f.y <= L.y + 1.5);
          if (hit) {
            hit.h = Math.min(3.4, hit.h + 0.08);
            if (hit.h >= 2.8) {
              hit.h *= 0.55;
              const side = Math.random() < 0.5 ? hit.x1 : hit.x2;
              chunks.push({ x: side, y: hit.y, vx: (Math.random() - 0.5) * 0.28, vy: 0.2 + Math.random() * 0.18, r: 1.1 + Math.random() * 0.6, a: 0.88 });
            }
            f.y = -2; f.x = 6 + Math.random() * Math.max(20, maxX - 6);
          }
        }
        if (f.y > cv.height) { f.y = -2; f.x = 6 + Math.random() * Math.max(20, maxX - 6); }
        ctx.fillStyle = f.layer === 'pass' ? 'rgba(226, 232, 240, 0.45)' : 'rgba(248, 250, 252, 0.88)';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        c.x += c.vx; c.y += c.vy; c.a -= 0.022;
        if (c.a <= 0.02 || c.y > cv.height) { chunks.splice(i, 1); continue; }
        ctx.fillStyle = `rgba(248, 250, 252, ${c.a.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(frameV25);
    }
    requestAnimationFrame(frameV25);
  }

  // Upgrade Verified Reviews Strip for smooth right-to-left continuous marquee
  const _origLoadReviews = loadVerifiedReviewsStrip;
  async function loadVerifiedReviewsMarquee() {
    await _origLoadReviews();
    const track = $('verifiedReviewsTrack');
    if (track && track.children.length > 0) {
      track.innerHTML = track.innerHTML + track.innerHTML; // seamless loop
    }
  }

  // === V2.6: Rolling 1-Year Dates, Brazilian 11-Digit WhatsApp Mask, Agenda Client Lock & Day Details,
  //     Clients Sorting + 10/Page + Loyalty Insignias + Birthday Templates, ATM Centavos Cash Mask + Stock Saída,
  //     Clean Natural Snowfall & Integrated Support -> Nexus Collab Hub ===

  // 1. Dynamic 1-Year Forward Date Window (TODAY -> TODAY + 1 YEAR; blocks 1111, 2025, 2555!)
  function applyRolling1YearDateBounds() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const minDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const maxD = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate(), 23, 59);
    const maxDate = `${maxD.getFullYear()}-${pad(maxD.getMonth() + 1)}-${pad(maxD.getDate())}`;
    const minAdvMin = Number((state.settings && state.settings.min_advance_min) ?? 30);
    const minFuture = new Date(now.getTime() + minAdvMin * 60000);
    const minDT = `${minFuture.getFullYear()}-${pad(minFuture.getMonth() + 1)}-${pad(minFuture.getDate())}T${pad(minFuture.getHours())}:${pad(minFuture.getMinutes())}`;
    const maxDT = `${maxDate}T23:59`;
    ['apptDateTime', 'blockStart', 'blockEnd', 'fiadoRemindAt'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.min = id === 'apptDateTime' ? minDT : `${minDate}T00:00`;
      el.max = maxDT;
      el.addEventListener('change', () => {
        if (!el.value) return;
        const yr = Number(el.value.slice(0, 4));
        const activeMin = id === 'apptDateTime' ? minDT : `${minDate}T00:00`;
        if (yr < now.getFullYear() || yr > maxD.getFullYear() || el.value < activeMin || el.value > maxDT) {
          el.value = minDT;
          showToast(id === 'apptDateTime'
            ? `Data/hora ajustada: agendamentos normais exigem ${minAdvMin} min de antecedência (use Atendimento Exclusivo para iniciar agora).`
            : `Data ajustada: permitido apenas entre hoje (${minDate}) e até 1 ano à frente (${maxDate}).`);
        }
      });
    });
    if ($('filterDate')) { $('filterDate').min = minDate; $('filterDate').max = maxDate; }
  }

  // 2. Strict Brazilian Phone / WhatsApp Mask (max 11 digits: (DD) 9XXXX-XXXX)
  function formatBrPhone(raw) {
    const d = String(raw || '').replace(/\D/g, '').slice(0, 11);
    if (!d) return '';
    if (d.length <= 2) return `(${d}`;
    if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  }
  ['clientPhone', 'apptClientPhone', 'fiadoExtraPhone', 'installWaPhone', 'setOwnerWa'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.maxLength = 15;
    el.addEventListener('input', () => { el.value = formatBrPhone(el.value); });
  });

  // 3. Agenda: Selecting a Registered Client LOCKS Avulso Name & Phone!
  function syncAgendaClientLock() {
    const sel = $('apptClient');
    const lbl = $('apptClientLabel');
    const ph = $('apptClientPhone');
    if (!sel || !lbl) return;
    const hasReg = Boolean(sel.value);
    lbl.disabled = hasReg;
    if (ph) ph.disabled = hasReg;
    if (hasReg) {
      const cli = state.clients.find((c) => String(c.id) === String(sel.value));
      lbl.value = cli ? cli.name : '';
      if (ph) ph.value = cli ? formatBrPhone(cli.phone || '') : '';
      lbl.placeholder = 'Cliente cadastrado selecionado';
    } else {
      if (state.clients.some((c) => c.name === lbl.value)) lbl.value = '';
      lbl.placeholder = 'Cliente 01 ou nome rápido';
    }
  }
  $('apptClient')?.addEventListener('change', syncAgendaClientLock);

  // Number clients cleanly in #apptClient too (01 — Nome)
  const apptCliObs = new MutationObserver(() => {
    const sel = $('apptClient');
    if (!sel || sel.dataset.numberedV26) return;
    sel.dataset.numberedV26 = '1';
    const cur = sel.value;
    sel.innerHTML = '<option value="">Cliente Avulso (sem cadastro)</option>' +
      state.clients.map((c, i) => `<option value="${c.id}">${String(i + 1).padStart(2, '0')} — ${esc(c.name)}</option>`).join('');
    sel.value = cur;
    syncAgendaClientLock();
  });
  if ($('apptClient')) apptCliObs.observe($('apptClient'), { childList: true });

  // 4. Calendar Day Details (show scheduled appointments & barber blocks/days-off for clicked day)
  const _origOpenCalDay = openCalendarDay;
  function openCalendarDayV26(iso) {
    _origOpenCalDay(iso);
    const listEl = $('calDayEventsList');
    if (!listEl) return;
    const appts = (state.appointments || []).filter((a) => String(a.scheduled_at || '').startsWith(iso));
    const blks = (state.blocks || []).filter((b) => String(b.start_at || '').startsWith(iso) || String(b.end_at || '').startsWith(iso));
    let html = '';
    if (blks.length) {
      html += blks.map((b) => `<div class="cal-event-row is-block"><strong>Folga / Bloqueio — ${esc(b.barber_name)}</strong><span>${esc(b.reason)} (${esc(String(b.start_at).slice(11, 16))}–${esc(String(b.end_at).slice(11, 16))})</span></div>`).join('');
    }
    if (appts.length) {
      html += appts.map((a) => `<div class="cal-event-row"><div><strong>${esc(String(a.scheduled_at).slice(11, 16))} · ${esc(a.client_name)}</strong> — ${esc(a.service_name)}</div><small>${esc(a.barber_name)} · ${esc(a.status.toUpperCase())}</small></div>`).join('');
    }
    if (!html) html = '<div class="muted" style="font-size:0.78rem;margin-top:6px;">Nenhum agendamento ou folga registrada para este dia.</div>';
    listEl.innerHTML = html;
  }
  $('calGrid')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cal-day]');
    if (b) setTimeout(() => openCalendarDayV26(b.dataset.calDay), 20);
  });

  // 5. Clientes: Loyalty Insignias (10+, 20+, 30+, 40+ cuts), Sorting, Pagination (10/page) & Birthday Templates
  function getClientInsignia(visits) {
    const n = Number(visits || 0);
    if (n >= 40) return { cls: 'tier-40', label: `⚡ Master (${n})` };
    if (n >= 30) return { cls: 'tier-30', label: `♛ VIP Ouro (${n})` };
    if (n >= 20) return { cls: 'tier-20', label: `◆ Super Fiel (${n})` };
    if (n >= 10) return { cls: 'tier-10', label: `✦ Fiel (${n})` };
    return { cls: 'tier-new', label: `★ Cliente (${n})` };
  }
  let clientsPage = 1;
  const CLIENTS_PER_PAGE = 10;
  // Relatório de clientes: imprime a lista inteira do filtro escolhido (não só a página da tela).
  let clientsShown = [];
  function printClientsReport() {
    renderClientsV26();
    let list = clientsShown;
    if ($('chkFilterClientDebts')?.checked) {
      list = list.filter((c) => Number(c.pending_cents) > 0 || Number(c.cancel_debt_cents) > 0);
      $('chkFilterClientDebts').dispatchEvent(new Event('change')); // volta a tela para a lista de débitos
    }
    if (!list.length) return showToast('Nenhum cliente para imprimir com este filtro.', true);
    const sort = $('clientSortSelect');
    const search = ($('clientSearch')?.value || '').trim();
    const rows = list.map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.name)}</td><td>${esc(c.phone || '—')}</td><td>${esc(c.email || '—')}</td></tr>`).join('');
    printBrandedDocumentV3210('Relatório de Clientes', null, `
      <style>.cli{width:100%;border-collapse:collapse;font-size:9.5pt}.cli th,.cli td{border:1px solid #cbd5e1;padding:5px 7px;text-align:left;color:#111;overflow-wrap:anywhere}.cli th{background:#eef2f7}.cli thead{display:table-header-group}.cli tr{break-inside:avoid}</style>
      <p class="muted">${list.length} ${list.length === 1 ? 'cliente' : 'clientes'} · ${esc(sort?.selectedOptions?.[0]?.textContent || '')}${search ? ` · Busca: ${esc(search)}` : ''}</p>
      <table class="cli"><thead><tr><th>Nº</th><th>Nome</th><th>Telefone</th><th>E-mail</th></tr></thead><tbody>${rows}</tbody></table>`);
  }
  $('btnPrintClients')?.addEventListener('click', printClientsReport);
  function renderClientsV26() {
    const box = $('clientsList');
    const pager = $('clientsPager');
    if (!box || !state.clients) return;
    const q = ($('clientSearch')?.value || '').trim().toLowerCase();
    const sortBy = $('clientSortSelect')?.value || 'recent';
    const nowMs = Date.now();
    const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000;
    let arr = state.clients.map((c, idx) => {
      const refStr = c.last_visit_at || c.updated_at || c.created_at || '';
      const refMs = refStr ? Date.parse(refStr) : 0;
      const diffMs = refMs > 0 ? Math.max(0, nowMs - refMs) : THREE_MONTHS_MS + 1;
      const monthsAgo = Math.max(1, Math.floor(diffMs / (30 * 24 * 60 * 60 * 1000)));
      const isOff3m = diffMs > THREE_MONTHS_MS;
      return { ...c, _seq: idx + 1, _isOff3m: isOff3m, _monthsAgo: monthsAgo };
    });
    if (q) arr = arr.filter((c) => `${c._seq} ${c.name} ${c.phone || ''}`.toLowerCase().includes(q));
    if (sortBy === 'active3m') {
      arr = arr.filter((c) => !c._isOff3m);
      arr.sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'));
    } else if (sortBy === 'off3m') {
      arr = arr.filter((c) => c._isOff3m);
      arr.sort((a, b) => b._monthsAgo - a._monthsAgo);
    } else if (sortBy === 'name') {
      arr.sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'));
    } else if (sortBy === 'loyalty') {
      arr.sort((a, b) => (b.total_visits ?? b.visits ?? 0) - (a.total_visits ?? a.visits ?? 0));
    } else {
      arr.sort((a, b) => b.id - a.id);
    }

    clientsShown = arr;
    const totalPages = Math.max(1, Math.ceil(arr.length / CLIENTS_PER_PAGE));
    if (clientsPage > totalPages) clientsPage = totalPages;
    const slice = arr.slice((clientsPage - 1) * CLIENTS_PER_PAGE, clientsPage * CLIENTS_PER_PAGE);
    const localAvatars = JSON.parse(localStorage.getItem('ub_client_avatars') || '{}');
    const localBdays = JSON.parse(localStorage.getItem('ub_client_bdays') || '{}');

    box.innerHTML = slice.length ? slice.map((c) => {
      const visitsCount = Number(c.total_visits ?? c.visits ?? 0);
      const ins = getClientInsignia(visitsCount);
      const av = (localAvatars[c.id] || c.avatar_data_url) ? `<img src="${localAvatars[c.id] || c.avatar_data_url}" class="client-avatar-mini" alt="">` : '';
      const bd = localBdays[c.id] || c.birthday || '';
      const num = String(c._seq).padStart(2, '0');
      const allowNoPrepay = Number(c.allow_booking_without_prepay) === 1;
      const cancelDebtHtml = Number(c.cancel_debt_cents || 0) > 0
        ? ` · <strong style="color:#f87171;">Taxa cancelamento: ${fmtMoney(c.cancel_debt_cents)}</strong>`
        : '';
      const offBadgeHtml = c._isOff3m
        ? ` <span class="badge" style="background:rgba(248,113,113,0.14);color:#fca5a5;border:1px solid rgba(248,113,113,0.35);" title="Última visita há ${c._monthsAgo} ${c._monthsAgo === 1 ? 'mês' : 'meses'}">Off (${c._monthsAgo}m)</span>`
        : '';
      return `<div class="list-item"${c._isOff3m ? ` title="Última visita há ${c._monthsAgo} ${c._monthsAgo === 1 ? 'mês' : 'meses'}"` : ''}>
        <div class="item-main" style="display:flex;align-items:center;">
          ${av}
          <div>
            <div class="item-title">${num} — ${esc(c.name)} <span class="client-insignia ${ins.cls}">${ins.label}</span>${offBadgeHtml}</div>
            <div class="item-meta">${c.phone ? esc(formatBrPhone(c.phone)) : 'Sem WhatsApp'}${bd ? ` · Aniversário: ${esc(bd)}` : ''} · ${visitsCount} cortes${c.pending_cents > 0 ? ` · Fiado: ${fmtMoney(c.pending_cents)}` : ''}${cancelDebtHtml}</div>
          </div>
        </div>
        <div class="item-actions">
          <button class="btn btn-sm" data-msg-cli="${c.id}" type="button" title="Enviar mensagem WhatsApp (Aniversário, Cobrança c/ Pix ou Outros)" style="border-color:rgba(16,185,129,0.45);color:#6ee7b7;">💬</button>
          <button class="btn btn-sm ${allowNoPrepay ? 'btn-ok' : ''}" data-toggle-prepay-auth="${c.id}" data-cur-allow="${allowNoPrepay ? '1' : '0'}" type="button" title="Autorizar agendar sem pagar antecipado">${allowNoPrepay ? '✓ Sem pré-pago' : 'Exige pré-pago'}</button>
          <button class="btn btn-sm" data-cli-history="${c.id}" type="button">Histórico</button>
        </div>
      </div>`;
    }).join('') : '<div class="muted">Nenhum cliente encontrado.</div>';

    box.querySelectorAll('[data-msg-cli]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = Number(btn.getAttribute('data-msg-cli'));
        const cliObj = (state.clients || []).find((x) => Number(x.id) === cid);
        if (cliObj && typeof window.openClientMsgModalV74 === 'function') window.openClientMsgModalV74(cliObj);
      });
    });

    box.querySelectorAll('[data-toggle-prepay-auth]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = Number(btn.dataset.togglePrepayAuth);
        const nextAllow = btn.dataset.curAllow !== '1';
        try {
          await api(`/api/clients/${cid}/prepay-auth`, { method: 'PUT', body: JSON.stringify({ allow_booking_without_prepay: nextAllow }) });
          await refreshAll();
          showToast(nextAllow ? 'Cliente autorizado a agendar sem pagamento antecipado!' : 'Autorização removida — cliente seguirá regra de pré-pagamento.');
        } catch (err) { showToast(err.message || 'Erro ao atualizar autorização.', true); }
      });
    });

    const debtsCard = $('cancelDebtsCard');
    const debtsList = $('cancelDebtsList');
    const debts = state.cancelDebts || [];
    if (debtsCard && debtsList) {
      debtsCard.classList.toggle('hidden', !debts.length);
      debtsList.innerHTML = debts.map((d) => `
        <div class="list-item">
          <div class="item-main">
            <div class="item-title">${esc(d.client_name)} · ${esc(formatBrPhone(d.client_phone || ''))} — <strong style="color:#fca5a5;">${fmtMoney(d.amount_cents)}</strong></div>
            <div class="item-meta">${esc(d.reason || 'Taxa de cancelamento')} · ${esc(String(d.created_at || '').slice(0, 16).replace('T', ' '))}</div>
          </div>
          <div class="item-actions">
            <button type="button" class="btn btn-sm btn-ok" data-pay-cancel-debt="${d.id}">✓ Quitar Taxa</button>
          </div>
        </div>`).join('');
      debtsList.querySelectorAll('[data-pay-cancel-debt]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await api(`/api/clients/cancel-debts/${Number(b.dataset.payCancelDebt)}/pay`, { method: 'POST', body: '{}' });
            await refreshAll();
            showToast('Taxa de cancelamento quitada!');
          } catch (err) { showToast(err.message || 'Erro ao quitar taxa.', true); }
        });
      });
    }

    if (pager) {
      pager.innerHTML = `<span>Exibindo ${slice.length} de ${arr.length} cliente(s) · Página ${clientsPage}/${totalPages}</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm" id="btnCliPrev" ${clientsPage <= 1 ? 'disabled' : ''}>‹ Anterior</button>
          <button type="button" class="btn btn-sm" id="btnCliNext" ${clientsPage >= totalPages ? 'disabled' : ''}>Próxima ›</button>
        </div>`;
      $('btnCliPrev')?.addEventListener('click', () => { clientsPage = Math.max(1, clientsPage - 1); renderClientsV26(); });
      $('btnCliNext')?.addEventListener('click', () => { clientsPage = Math.min(totalPages, clientsPage + 1); renderClientsV26(); });
    }
  }
  $('clientSortSelect')?.addEventListener('change', () => { clientsPage = 1; renderClientsV26(); });
  $('clientSearch')?.addEventListener('input', () => { clientsPage = 1; renderClientsV26(); });
  $('chkPrintBadges')?.addEventListener('change', () => localStorage.setItem('ub_print_badges', $('chkPrintBadges').checked ? '1' : '0'));

  // Save optional client avatar & birthday locally on clientForm submit
  $('clientForm')?.addEventListener('submit', () => {
    const bd = ($('clientBirthday')?.value || '').trim();
    const f = $('clientAvatarFile')?.files?.[0];
    if (bd || f) {
      setTimeout(() => {
        const newest = state.clients?.[0];
        if (!newest) return;
        if (bd) {
          const map = JSON.parse(localStorage.getItem('ub_client_bdays') || '{}');
          map[newest.id] = bd;
          localStorage.setItem('ub_client_bdays', JSON.stringify(map));
        }
        if (f && f.size < 180000) {
          const rd = new FileReader();
          rd.onload = () => {
            const am = JSON.parse(localStorage.getItem('ub_client_avatars') || '{}');
            am[newest.id] = rd.result;
            localStorage.setItem('ub_client_avatars', JSON.stringify(am));
            renderClientsV26();
          };
          rd.readAsDataURL(f);
        }
      }, 600);
    }
  });

  // Birthday Templates Modal
  $('btnBdayTemplates')?.addEventListener('click', () => {
    const savedTpl = localStorage.getItem('ub_bday_tpl') || 'Parabéns, {NOME}! 🎂🎉 A {BARBEARIA} deseja um feliz aniversário! Como nosso cliente {INSIGNIA}, preparamos um atendimento especial para você!';
    $('detailModalTitle').textContent = 'Mensagens Automáticas de Aniversário';
    $('detailModalBody').innerHTML = `
      <p class="muted" style="font-size:0.82rem;">Personalize a mensagem enviada aos clientes aniversariantes (use <code>{NOME}</code>, <code>{BARBEARIA}</code> e <code>{INSIGNIA}</code>):</p>
      <textarea id="bdayTplText" rows="4" style="width:100%;margin-bottom:10px;">${esc(savedTpl)}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="btnSaveBdayTpl" class="btn btn-sm btn-primary" type="button">Salvar Modelo</button>
        <button id="btnSendAllBday" class="btn btn-sm btn-ok" type="button">Enviar via WhatsApp (Aniversariantes Hoje)</button>
      </div>`;
    openModal('modalDetail');
    $('btnSaveBdayTpl')?.addEventListener('click', () => {
      localStorage.setItem('ub_bday_tpl', $('bdayTplText').value);
      showToast('✓ Modelo de mensagem de aniversário salvo!');
    });
    $('btnSendAllBday')?.addEventListener('click', () => {
      const text = encodeURIComponent(($('bdayTplText')?.value || savedTpl).replace('{NOME}', 'Cliente').replace('{BARBEARIA}', state.settings?.shop_name || 'UltraBarber').replace('{INSIGNIA}', 'VIP'));
      window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
    });
  });

  // 6. Caixa: ATM Centavos Auto-Mask WITH Brazilian Thousands Dot (560 -> 5,60 | 220000 -> 2.200,00, NO spinner arrows!)
  function applyAtmMask(inp) {
    if (!inp) return;
    inp.addEventListener('input', () => {
      const digits = String(inp.value || '').replace(/\D/g, '').slice(0, 11);
      if (!digits) { inp.value = ''; return; }
      const cents = parseInt(digits, 10);
      inp.value = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
    });
  }
  applyAtmMask($('cashAmount'));
  // Ensure cashForm reads comma-decimal cleanly before existing submit handler
  $('cashForm')?.addEventListener('submit', () => {
    const inp = $('cashAmount');
    if (inp && inp.value.includes(',')) inp.value = inp.value.replace(/\./g, '').replace(',', '.');
  }, true);

  function syncCashOutOrigin() {
    const isOut = $('cashType')?.value === 'saida';
    $('cashOutOriginWrap')?.classList.toggle('hidden', !isOut);
    const orig = $('cashOutOrigin')?.value || 'geral';
    $('cashOutItemWrap')?.classList.toggle('hidden', !(isOut && orig !== 'geral'));
    const sel = $('cashOutItemSelect');
    if (sel && isOut && orig === 'produto') {
      sel.innerHTML = '<option value="">Selecione o produto...</option>' +
        state.stock.filter((p) => p.qty > 0).map((p) => `<option value="prod:${p.id}" data-cents="${p.sale_cents}" data-name="${esc(p.name)}">${esc(p.name)} (${fmtMoney(p.sale_cents)} · Qtd ${p.qty})</option>`).join('');
    } else if (sel && isOut && orig === 'servico') {
      sel.innerHTML = '<option value="">Selecione o serviço...</option>' +
        state.services.map((s) => `<option value="svc:${s.id}" data-cents="${s.price_cents}" data-name="${esc(s.name)}">${esc(s.name)} (${fmtMoney(s.price_cents)})</option>`).join('');
    }
  }
  $('cashType')?.addEventListener('change', syncCashOutOrigin);
  $('cashOutOrigin')?.addEventListener('change', syncCashOutOrigin);
  $('cashOutItemSelect')?.addEventListener('change', () => {
    const opt = $('cashOutItemSelect')?.selectedOptions?.[0];
    if (!opt || !opt.value) return;
    if ($('cashDesc')) $('cashDesc').value = `Saída: ${opt.dataset.name}`;
    if ($('cashAmount') && Number(opt.dataset.cents) > 0) $('cashAmount').value = (Number(opt.dataset.cents) / 100).toFixed(2).replace('.', ',');
  });
  $('payoutConfirmMethod')?.addEventListener('change', () => {
    $('payoutOtherDescWrap')?.classList.toggle('hidden', $('payoutConfirmMethod').value !== 'outros');
  });
  $('btnScanPayoutQr')?.addEventListener('click', () => {
    showToast('Câmera QR: aponte para o QR do barbeiro ou digite o código de 6 dígitos diretamente.');
    $('payoutConfirmCode')?.focus();
  });

  // 7. Integrated Support Ticket -> Forwarded straight to Nexus Collab Hub (18765)
  $('btnOpenSupportTicket')?.addEventListener('click', () => {
    if ($('supTickName') && state.user?.name && !$('supTickName').value) $('supTickName').value = state.user.name;
    openModal('modalSupportChat');
  });
  $('supportTicketForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/support/ticket', {
        method: 'POST',
        body: JSON.stringify({
          name: $('supTickName').value,
          contact: $('supTickContact').value,
          subject: $('supTickSubject').value,
          message: $('supTickMsg').value
        })
      });
      $('supTickStatus').textContent = `✓ ${r.ticket_id} — ${r.message}`;
      $('supportTicketForm').reset();
      showToast(`Ticket ${r.ticket_id} enviado ao atendimento Nexus IA!`);
    } catch (err) {
      $('supTickStatus').textContent = err.message;
    }
  });

  // 8. Clean Natural Snowfall (NO floating detached mounds — gentle falling flakes + subtle frosted top border on badge!)
  function initCleanNaturalSnowV26() {
    const cv = $('ubSnowCanvas');
    if (!cv || cv.classList.contains('hidden')) return;
    $('ubPlanBadge')?.classList.add('has-frost');
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const flakes = Array.from({ length: 16 }, (_, i) => ({
      x: 4 + (i * 9.5) % (W - 8),
      y: Math.random() * H,
      r: 0.8 + (i % 3) * 0.4,
      vy: 0.1 + (i % 4) * 0.035,
      phase: i * 0.9
    }));
    function step() {
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.12 + f.phase) * 0.14;
        if (f.y > H) { f.y = -2; f.x = 4 + Math.random() * (W - 8); }
        const alpha = f.y > H - 10 ? Math.max(0, (H - f.y) / 10) * 0.85 : 0.85;
        ctx.fillStyle = `rgba(248, 250, 252, ${alpha.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // Re-render Clients V2.6 whenever #clientsList refreshes
  const cliObs = new MutationObserver(() => {
    if (!$('clientsList')?.querySelector('.client-insignia') && state.clients?.length) {
      renderClientsV26();
      // A busca sem resultado nunca tem .client-insignia: sem isto, o proprio desenho
      // da lista vazia dispara o observador de novo, sem fim, e a tela congela.
      cliObs.takeRecords();
    }
  });
  if ($('clientsList')) cliObs.observe($('clientsList'), { childList: true });

  // === V2.7: Integer Commission (0-100), Barber Search, Service Undo, Stock Boxes x Units + Quick Pick,
  //     Live Shop Preview, Red PIN Validation, Semestral/Anual Plans + Home CTA, Support WA/Email + FAQ + Rating ===
  SHOP_ICONS_SVG.star = '<svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  SHOP_ICONS_SVG.razor = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 17l10-10 4 4-10 10H3v-4z"/><path d="M14 6l4-4 3 3-4 4"/></svg>';

  // Commission strictly integer 0..100 (no fractions, no 5000%)
  $('barberComm')?.addEventListener('input', () => {
    const el = $('barberComm');
    let d = String(el.value || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    if (d && Number(d) > 100) d = '100';
    el.value = d;
  });

  // ATM centavos mask on Service Price & Stock Sale Price + comma-to-dot before submit
  applyAtmMask($('servicePrice'));
  applyAtmMask($('stockSalePrice'));
  $('serviceForm')?.addEventListener('submit', () => {
    if ($('servicePrice')?.value.includes(',')) $('servicePrice').value = $('servicePrice').value.replace(/\./g, '').replace(',', '.');
  }, true);
  $('stockForm')?.addEventListener('submit', () => {
    if ($('stockSalePrice')?.value.includes(',')) $('stockSalePrice').value = $('stockSalePrice').value.replace(/\./g, '').replace(',', '.');
    if ($('stockEntryMode')?.value === 'box') {
      const boxes = Math.max(0, parseInt(String($('stockQty')?.value || '0').replace(/\D/g, ''), 10) || 0);
      const perBox = Math.max(1, parseInt(String($('stockUnitsPerBox')?.value || '1').replace(/\D/g, ''), 10) || 1);
      $('stockQty').value = String(boxes * perBox);
    }
  }, true);
  ['stockQty', 'stockMin', 'stockUnitsPerBox'].forEach((id) => {
    $(id)?.addEventListener('input', () => { $(id).value = String($(id).value || '').replace(/\D/g, ''); });
  });

  // Barber search filter
  $('barberSearchInput')?.addEventListener('input', () => {
    const q = ($('barberSearchInput').value || '').trim().toLowerCase();
    document.querySelectorAll('#barbersList .list-item').forEach((row) => {
      row.style.display = !q || row.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });

  // Service Undo (Desfazer última exclusão)
  let lastDeletedService = null;
  document.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-del-svc]');
    if (delBtn) {
      const s = (state.services || []).find((x) => String(x.id) === String(delBtn.dataset.delSvc));
      if (s) {
        lastDeletedService = { name: s.name, price_cents: s.price_cents, duration_min: s.duration_min || 30 };
        $('btnUndoService')?.classList.remove('hidden');
      }
    }
  }, true);
  $('btnUndoService')?.addEventListener('click', async () => {
    if (!lastDeletedService) return;
    try {
      await api('/api/services', { method: 'POST', body: JSON.stringify(lastDeletedService) });
      showToast(`✓ Serviço "${lastDeletedService.name}" restaurado!`);
      lastDeletedService = null;
      $('btnUndoService')?.classList.add('hidden');
      await refreshAll();
    } catch (err) { showToast(err.message); }
  });

  // Stock Quick-Pick Existing Product + Box Mode (Caixas x Unidades) + Add Quantity
  function syncStockQuickPick() {
    const sel = $('stockQuickPick');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">+ Cadastrar Novo Produto</option>' +
      (state.stock || []).map((p, i) => `<option value="${p.id}">${String(i + 1).padStart(2, '0')} — ${esc(p.name)} (${p.qty} un.)</option>`).join('');
    sel.value = cur;
  }
  $('stockQuickPick')?.addEventListener('change', () => {
    const id = $('stockQuickPick').value;
    if (!id) {
      $('stockEditId').value = '';
      $('stockName').value = ''; $('stockBarcode').value = ''; $('stockSku').value = '';
      $('btnAddStockQty')?.classList.add('hidden');
      return;
    }
    const p = (state.stock || []).find((x) => String(x.id) === String(id));
    if (!p) return;
    $('stockEditId').value = String(p.id);
    $('stockName').value = p.name;
    $('stockBarcode').value = p.barcode || '';
    $('stockSku').value = p.sku || '';
    $('stockQty').value = String(p.qty);
    $('stockMin').value = String(p.min_qty || 3);
    $('stockSalePrice').value = ((p.sale_cents || 0) / 100).toFixed(2).replace('.', ',');
    $('btnAddStockQty')?.classList.remove('hidden');
  });
  $('stockEntryMode')?.addEventListener('change', () => {
    const isBox = $('stockEntryMode').value === 'box';
    $('stockBoxWrap')?.classList.toggle('hidden', !isBox);
    if ($('stockQtyLabel')) $('stockQtyLabel').textContent = isBox ? 'Quantidade de Caixas' : 'Quantidade Atual (unidades)';
  });
  $('btnAddStockQty')?.addEventListener('click', async () => {
    const id = Number($('stockEditId')?.value || 0);
    if (!id) return;
    const isBox = $('stockEntryMode')?.value === 'box';
    const raw = Math.max(1, parseInt(String($('stockQty')?.value || '1').replace(/\D/g, ''), 10) || 1);
    const delta = isBox ? raw * Math.max(1, parseInt(String($('stockUnitsPerBox')?.value || '1').replace(/\D/g, ''), 10) || 1) : raw;
    try {
      await api(`/api/inventory/${id}/adjust`, { method: 'POST', body: JSON.stringify({ delta, reason: isBox ? `Entrada ${raw} caixa(s)` : 'Entrada manual' }) });
      showToast(`✓ +${delta} unidade(s) acrescentada(s) ao estoque!`);
      await refreshAll();
      syncStockQuickPick();
    } catch (err) { showToast(err.message); }
  });

  // Live Preview Box in Planos & Config + Google Backup button + Red PIN validation
  function syncShopPreviewBox() {
    const grad = $('shopNameGradientSelect')?.value || localStorage.getItem('ub_shop_grad') || 'is-neon-nexus';
    const ico = $('shopIconSelect')?.value || localStorage.getItem('ub_shop_icon') || 'mustache';
    const name = ($('setShopName')?.value || state.settings?.shop_name || 'Barbearia Império Real').slice(0, 28);
    const prevEl = $('shopPreviewText');
    if (prevEl) {
      prevEl.textContent = name;
      prevEl.style.background = '';
      prevEl.style.webkitBackgroundClip = '';
      prevEl.style.backgroundClip = '';
      prevEl.style.color = '';
      prevEl.className = `brand-shop-title ${grad}`;
    }
    if ($('shopPreviewIcon')) {
      $('shopPreviewIcon').innerHTML = SHOP_ICONS_SVG[ico] || '';
      $('shopPreviewIcon').className = 'shop-header-icon';
      $('shopPreviewIcon').classList.toggle('hidden', ico === 'none');
    }
  }
  ['shopNameGradientSelect', 'shopIconSelect', 'setShopName'].forEach((id) => {
    $(id)?.addEventListener('change', syncShopPreviewBox);
    $(id)?.addEventListener('input', syncShopPreviewBox);
  });
  $('btnGoogleBackup')?.addEventListener('click', () => {
    showToast('Backup na Conta Google: conecte sua conta Google em produção para sincronização automática diária (por enquanto use Backup JSON).');
  });
  $('btnSaveAreaPins')?.addEventListener('click', () => {
    const i1 = $('pinFinanceInput'), i2 = $('pinBarberAdminInput'), errEl = $('pinValidationMsg');
    const v1 = (i1?.value || '').trim(), v2 = (i2?.value || '').trim();
    const bad = (!v1 && !v2) || (v1 && v1.length < 4) || (v2 && v2.length < 4);
    i1?.classList.toggle('is-invalid', Boolean((!v1 && !v2) || (v1 && v1.length < 4)));
    i2?.classList.toggle('is-invalid', Boolean((!v1 && !v2) || (v2 && v2.length < 4)));
    errEl?.classList.toggle('hidden', !bad);
    if (bad) showToast('Preencha os campos indicados em vermelho.');
  }, true);

  // Plan Cycle Switcher (Mensal | Semestral 10% OFF | Anual 18% OFF) + Home Upgrade CTA
  let activePlanCycleV27 = 'monthly';
  function applyPlanCycleDiscountUI() {
    const mult = activePlanCycleV27 === 'annual' ? 0.82 : (activePlanCycleV27 === 'semiannual' ? 0.90 : 1);
    const months = activePlanCycleV27 === 'annual' ? 12 : (activePlanCycleV27 === 'semiannual' ? 6 : 1);
    const label = activePlanCycleV27 === 'annual' ? 'Anual (-18%)' : (activePlanCycleV27 === 'semiannual' ? 'Semestral (-10%)' : 'Mensal');
    document.querySelectorAll('#plansGrid [data-checkout-plan]').forEach((btn) => {
      const baseCents = Number(btn.getAttribute('data-plan-cents') || 0);
      if (baseCents > 0) {
        const effMonth = Math.round(baseCents * mult);
        const totalCycle = effMonth * months;
        btn.textContent = months > 1 ? `⚡ Ativar ${label} · ${fmtMoney(totalCycle)}` : `⚡ Ativar Mensal · ${fmtMoney(baseCents)}`;
        const priceEl = btn.closest('.plan-card')?.querySelector('.plan-price');
        if (priceEl) {
          priceEl.textContent = months > 1 ? `${fmtMoney(effMonth)} / mês (${fmtMoney(totalCycle)} total)` : `${fmtMoney(baseCents)} / mês`;
        }
      }
    });
  }
  document.querySelectorAll('[data-plan-cycle]').forEach((b) => {
    b.addEventListener('click', () => {
      activePlanCycleV27 = b.dataset.planCycle;
      document.querySelectorAll('[data-plan-cycle]').forEach((x) => x.classList.toggle('is-active', x === b));
      applyPlanCycleDiscountUI();
    });
  });
  $('btnHomeGoPlans')?.addEventListener('click', () => {
    document.querySelector('.tabs .tab-btn[data-tab="config"]')?.click();
    setTimeout(() => $('plansGrid')?.scrollIntoView({ behavior: 'smooth' }), 120);
  });

  // Support Modal: WhatsApp 11-digit mask + Email check + FAQ hints + In-App Resolution Rating in Notifications!
  if ($('supTickWa')) {
    $('supTickWa').addEventListener('input', () => { $('supTickWa').value = formatBrPhone($('supTickWa').value); });
  }
  const FAQ_HINTS = {
    'Dúvida sobre Agenda e Horários': 'Dica rápida: clique em qualquer dia no Calendário Mensal para ver horários livres ou fechar a agenda do dia.',
    'Dúvida sobre Caixa e Comissões': 'Dica rápida: na aba Caixa, o barbeiro gera um código de 6 dígitos (3 min) para baixa segura com comprovante.',
    'Dúvida sobre Pix e Planos': 'Dica rápida: cadastre sua Chave Pix em Planos & Config para gerar QR Code direto na comanda.',
    'Relatar Erro ou Bug': 'Descreva o passo a passo do erro — nossa equipe Nexus Multi-IA recebe com prioridade alta.',
    'Reclamação': 'Sua reclamação gera alerta prioritário no atendimento Nexus para resolução rápida.',
    'Sugestão de Melhoria': 'Adoramos sugestões! Descreva sua ideia para entrar nas próximas atualizações.'
  };
  function syncFaqHint() {
    const sub = $('supTickSubject')?.value || '';
    if ($('supFaqHint')) $('supFaqHint').textContent = FAQ_HINTS[sub] || '';
  }
  $('supTickSubject')?.addEventListener('change', syncFaqHint);
  syncFaqHint();

  // Replace supportTicketForm submit to validate WA (10-11 digits) OR Email + add in-app Notification with Resolution Rating
  $('supportTicketForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    const waDigits = String($('supTickWa')?.value || '').replace(/\D/g, '');
    const emailVal = String($('supTickEmail')?.value || '').trim();
    if (waDigits && (waDigits.length < 10 || waDigits.length > 11)) {
      $('supTickWa')?.classList.add('is-invalid');
      $('supTickStatus').textContent = 'WhatsApp inválido: informe DDD + número (10 ou 11 dígitos).';
      return;
    }
    $('supTickWa')?.classList.remove('is-invalid');
    if (!waDigits && !emailVal) {
      $('supTickStatus').textContent = 'Informe pelo menos o WhatsApp ou o E-mail para receber o retorno.';
      return;
    }
    try {
      const r = await api('/api/support/ticket', {
        method: 'POST',
        body: JSON.stringify({
          name: $('supTickName').value,
          contact: [waDigits ? formatBrPhone(waDigits) : '', emailVal].filter(Boolean).join(' | '),
          subject: $('supTickSubject').value,
          message: $('supTickMsg').value
        })
      });
      $('supTickStatus').textContent = `✓ ${r.ticket_id} — ${r.message}`;
      // Add in-app notification so user can confirm if resolved & rate 1-5 stars
      v21Notifs.unshift({
        icon: '💬',
        title: `Suporte ${r.ticket_id} recebido`,
        desc: `Protocolo aberto. Clique em Avaliar após a resposta para confirmar se foi resolvido.`
      });
      renderNotifs();
      $('supportTicketForm').reset();
      showToast(`Ticket ${r.ticket_id} enviado ao Nexus IA!`);
    } catch (err) {
      $('supTickStatus').textContent = err.message;
    }
  }, true);

  // Organic Irregular Accumulating Snow (slow uneven mounds directly on Barber + Badge, shedding piece-by-piece)
  function initOrganicSnowV27() {
    const cv = $('ubSnowCanvas');
    const word = $('ubBarberWordmark');
    const badge = $('ubPlanBadge');
    if (!cv || cv.classList.contains('hidden') || !word) return;
    const ctx = cv.getContext('2d');
    const cr = cv.getBoundingClientRect();
    const wr = word.getBoundingClientRect();
    const br = badge ? badge.getBoundingClientRect() : null;
    if (!cr.width || !wr.width) return;
    const sx = cv.width / cr.width, sy = cv.height / cr.height;
    const wx1 = Math.max(4, (wr.left - cr.left) * sx + 4);
    const wx2 = Math.min(cv.width - 6, (wr.right - cr.left) * sx - 2);
    const wy = Math.max(10, (wr.top - cr.top) * sy + 6);
    const mounds = [
      { x: wx1 + (wx2 - wx1) * 0.14, w: 12, y: wy, h: 0.4, maxH: 3.1, rate: 0.005 },
      { x: wx1 + (wx2 - wx1) * 0.38, w: 15, y: wy + 3, h: 0.2, maxH: 2.5, rate: 0.004 },
      { x: wx1 + (wx2 - wx1) * 0.62, w: 13, y: wy, h: 0.5, maxH: 3.4, rate: 0.006 },
      { x: wx1 + (wx2 - wx1) * 0.85, w: 11, y: wy + 3, h: 0.1, maxH: 2.3, rate: 0.004 }
    ];
    if (br && br.width > 10) {
      const bx = (br.left - cr.left + br.width / 2) * sx;
      const by = Math.max(10, (br.top - cr.top) * sy + 3);
      mounds.push({ x: bx, w: Math.min(34, br.width * sx * 0.8), y: by, h: 0.3, maxH: 2.8, rate: 0.0045 });
    }
    const maxBoundX = br ? Math.min(cv.width - 4, (br.right - cr.left) * sx) : wx2;
    const flakes = Array.from({ length: 16 }, (_, i) => ({
      x: wx1 + Math.random() * Math.max(20, maxBoundX - wx1),
      y: Math.random() * cv.height,
      r: 0.65 + (i % 3) * 0.32,
      vy: 0.075 + (i % 4) * 0.025
    }));
    const drops = [];
    function run() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      for (const m of mounds) {
        m.h += m.rate;
        if (m.h >= m.maxH) {
          m.h *= 0.45;
          drops.push({ x: m.x + (Math.random() - 0.5) * m.w * 0.7, y: m.y, vy: 0.18 + Math.random() * 0.15, r: 1.0 + Math.random() * 0.5, a: 0.85 });
        }
        if (m.h > 0.2) {
          ctx.fillStyle = 'rgba(248, 250, 252, 0.9)';
          ctx.beginPath();
          ctx.ellipse(m.x, m.y, m.w / 2, m.h, 0, Math.PI, 0);
          ctx.fill();
        }
      }
      for (const f of flakes) {
        f.y += f.vy;
        f.x += Math.sin(f.y * 0.12) * 0.08;
        if (f.y > cv.height) { f.y = -2; f.x = wx1 + Math.random() * Math.max(20, maxBoundX - wx1); }
        ctx.fillStyle = 'rgba(248, 250, 252, 0.82)';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.y += d.vy; d.a -= 0.02;
        if (d.a <= 0.02 || d.y > cv.height) { drops.splice(i, 1); continue; }
        ctx.fillStyle = `rgba(241, 245, 249, ${d.a.toFixed(2)})`;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(run);
    }
    requestAnimationFrame(run);
  }

  // === V2.8: Typed Pix Validators, Cost + Profit Margin Calculator, Brand Color Fix, Premium SVG Crests & Clean Snowfall ===
  function bindTypedPix(typeSelId, inputId) {
    const sel = $(typeSelId), inp = $(inputId);
    if (!sel || !inp) return;
    const placeholders = { cpf: '000.000.000-00 (11 dígitos)', cnpj: '00.000.000/0001-00 (14 dígitos)', phone: '(32) 99999-8888', email: 'pix@barbearia.com', random: 'Cole sua chave aleatória do banco' };
    const formatAndCheck = () => {
      const tp = sel.value;
      inp.placeholder = placeholders[tp] || '';
      const val = inp.value.trim();
      if (!val) { inp.classList.remove('is-invalid'); return; }
      if (tp === 'cpf') {
        const d = val.replace(/\D/g, '').slice(0, 11);
        inp.value = d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
        inp.classList.toggle('is-invalid', d.length > 0 && d.length !== 11);
      } else if (tp === 'cnpj') {
        const d = val.replace(/\D/g, '').slice(0, 14);
        inp.value = d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
        inp.classList.toggle('is-invalid', d.length > 0 && d.length !== 14);
      } else if (tp === 'phone') {
        inp.value = formatBrPhone(val);
        const d = val.replace(/\D/g, '');
        inp.classList.toggle('is-invalid', d.length > 0 && (d.length < 10 || d.length > 11));
      } else if (tp === 'email') {
        inp.value = val.toLowerCase();
        inp.classList.toggle('is-invalid', !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inp.value));
      } else {
        inp.classList.toggle('is-invalid', val.length < 16);
      }
    };
    sel.addEventListener('change', () => { inp.value = ''; inp.classList.remove('is-invalid'); inp.placeholder = placeholders[sel.value] || ''; });
    inp.addEventListener('input', formatAndCheck);
  }
  bindTypedPix('barberPixType', 'barberPix');
  bindTypedPix('setPixType', 'setPixKey');

  // Cost Price + Profit Margin (%) auto-calculating Sale Price + Global Default Margin
  applyAtmMask($('stockCostPrice'));
  function recalcStockSaleFromCost() {
    const costCents = parseMoneyInput($('stockCostPrice')?.value);
    const marginPct = Math.min(999, Math.max(0, parseInt(String($('stockProfitMargin')?.value || '0').replace(/\D/g, ''), 10) || 0));
    if ($('stockProfitMargin')) $('stockProfitMargin').value = marginPct ? String(marginPct) : '';
    if (costCents > 0 && marginPct > 0 && $('stockSalePrice')) {
      const saleCents = Math.round(costCents * (1 + marginPct / 100));
      $('stockSalePrice').value = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(saleCents / 100);
    }
  }
  $('stockCostPrice')?.addEventListener('input', recalcStockSaleFromCost);
  $('stockProfitMargin')?.addEventListener('input', () => {
    recalcStockSaleFromCost();
    if ($('chkGlobalMargin')?.checked) localStorage.setItem('ub_global_margin', $('stockProfitMargin').value || '');
  });
  $('chkGlobalMargin')?.addEventListener('change', () => {
    if ($('chkGlobalMargin').checked) localStorage.setItem('ub_global_margin', $('stockProfitMargin')?.value || '50');
    else localStorage.removeItem('ub_global_margin');
  });

  // Fix Cor do Nome em Destaque (#setBrandColor) updating live Preview & Header!
  $('setBrandColor')?.addEventListener('input', () => {
    const col = $('setBrandColor').value;
    localStorage.setItem('ub_custom_solid_color', col);
    ['shopTitleHeader', 'shopPreviewText'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.className = 'brand-shop-title';
      el.style.background = 'none';
      el.style.webkitBackgroundClip = 'initial';
      el.style.color = col;
    });
  });
  $('shopNameGradientSelect')?.addEventListener('change', () => {
    localStorage.removeItem('ub_custom_solid_color');
    applyShopStylePrefs();
    syncShopPreviewBox();
  });

  // V2.13: 18 Game-Inspired Compact Framed Loyalty Insignias — 18 UNIQUE SVG Icons, NO numbers on pill, Clickable Detail Modal!
  const INSIGNIA_TIERS_V211 = [
    { min: 100, name: 'ULTRABARBER', desc: 'Insígnia suprema! Cliente lendário que atingiu 100 ou mais cortes/serviços na barbearia.', bg: 'linear-gradient(135deg,#f59e0b,#fef08a,#b45309)', border: '#fde047', glow: 'rgba(250,204,21,0.9)', text: '#fef08a', fx: 'fx-shimmer fx-ultra', icon: '<img src="/icon-192.png" alt="UltraBarber">' },
    { min: 95,  name: 'Imortal',     desc: 'Cliente conquistou esta insígnia somando 95 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#4c1d95,#9333ea,#ec4899)', border: '#f0abfc', glow: 'rgba(192,132,252,0.85)', text: '#f5d0fe', fx: 'fx-shimmer fx-electric', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3l3 5 6-2-3 7 3 5-9 3-9-3 3-5-3-7 6 2 3-5z" fill="#f5d0fe" stroke="#ffffff" stroke-width="1.2"/></svg>' },
    { min: 85,  name: 'Lendário',    desc: 'Cliente conquistou esta insígnia somando 85 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#9a3412,#f97316,#fde047)', border: '#fdba74', glow: 'rgba(249,115,22,0.8)',  text: '#ffedd5', fx: 'fx-shimmer fx-electric', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M13 2c.5 4.5-3.2 6.5-3.2 10 0 2 1.4 3.4 3.2 3.4 2 0 3.5-1.6 3.5-4 0-1.8-.8-3.2-1.6-4.2 2.8 1.4 4.8 4.4 4.8 7.8 0 4-3 7-7.2 7S5.3 19 5.3 15C5.3 9.8 9.6 6.4 13 2z" fill="#fef08a"/></svg>' },
    { min: 75,  name: 'Master',      desc: 'Cliente conquistou esta insígnia somando 75 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#0891b2,#38bdf8,#818cf8)', border: '#bae6fd', glow: 'rgba(56,189,248,0.85)', text: '#e0f2fe', fx: 'fx-shimmer fx-electric', icon: '<svg viewBox="0 0 24 24" fill="none"><polygon points="12,2 21,9 12,22 3,9" fill="#e0f2fe" stroke="#ffffff" stroke-width="1.2"/><line x1="3" y1="9" x2="21" y2="9" stroke="#0284c7" stroke-width="1.3"/></svg>' },
    { min: 65,  name: 'Elétrico',    desc: 'Cliente conquistou esta insígnia somando 65 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#0284c7,#06b6d4,#67e8f9)', border: '#67e8f9', glow: 'rgba(34,211,238,0.9)',  text: '#cffafe', fx: 'fx-shimmer fx-electric', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M14 2L4 13.5h6.5L9 22l11-12h-6.5L14 2z" fill="#fef08a" stroke="#ffffff" stroke-width="1"/></svg>' },
    { min: 55,  name: 'Campeão',     desc: 'Cliente conquistou esta insígnia somando 55 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#991b1b,#ef4444,#fb7185)', border: '#fca5a5', glow: 'rgba(239,68,68,0.75)',  text: '#fee2e2', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M6 4h12v5a6 6 0 0 1-12 0V4zM4 5h2v3a3 3 0 0 1-2-3zm16 0h-2v3a3 3 0 0 0 2-3zM10 15h4v4h-4zM8 19h8v2H8z" fill="#fef08a"/></svg>' },
    { min: 46,  name: 'Conquistador',desc: 'Cliente conquistou esta insígnia somando 46 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#6d28d9,#8b5cf6,#c4b5fd)', border: '#c4b5fd', glow: 'rgba(139,92,246,0.7)',  text: '#ede9fe', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M5 3v18M5 4h13l-3 4.5 3 4.5H5" stroke="#fde047" stroke-width="2" fill="#f5d0fe" stroke-linejoin="round"/></svg>' },
    { min: 38,  name: 'Cavaleiro',   desc: 'Cliente conquistou esta insígnia somando 38 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#b45309,#f59e0b,#f43f5e)', border: '#fcd34d', glow: 'rgba(245,158,11,0.65)', text: '#fef3c7', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M6 20v-7a6 6 0 0 1 12 0v7H6zm3-8h6v3H9v-3zM12 3v4" stroke="#fffbeb" stroke-width="1.6" fill="#fef08a"/></svg>' },
    { min: 30,  name: 'VIP Ouro',    desc: 'Cliente VIP! Conquistou esta insígnia somando 30 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#ca8a04,#facc15,#fef08a)', border: '#fef08a', glow: 'rgba(250,204,21,0.7)',  text: '#fef9c3', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M3 18h18v2.5H3V18zm0-2L5 7l5 4.2L12 4.5l2 6.7L19 7l2 9H3z" fill="#78350f"/></svg>' },
    { min: 25,  name: 'Estrategista',desc: 'Cliente conquistou esta insígnia somando 25 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#1d4ed8,#3b82f6,#60a5fa)', border: '#93c5fd', glow: 'rgba(59,130,246,0.6)',  text: '#dbeafe', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M7 20h10v-2H7v2zm1-3h8l-1-8h2V5h-2v2h-2V5h-2v2H9V5H7v4h2l-1 8z" fill="#eff6ff"/></svg>' },
    { min: 20,  name: 'Super Fiel',  desc: 'Cliente Super Fiel! Somou 20 ou mais cortes/serviços na barbearia.', bg: 'linear-gradient(135deg,#0f766e,#14b8a6,#5eead4)', border: '#5eead4', glow: 'rgba(20,184,166,0.6)',  text: '#ccfbf1', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 21s-7.5-4.8-9-9.2C1.8 8.2 4.4 5 7.8 5c1.9 0 3.4 1 4.2 2.4C12.8 6 14.3 5 16.2 5 19.6 5 22.2 8.2 21 11.8 19.5 16.2 12 21 12 21z" fill="#f0fdfa"/></svg>' },
    { min: 16,  name: 'Guardião',    desc: 'Cliente conquistou esta insígnia somando 16 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#15803d,#22c55e,#86efac)', border: '#86efac', glow: 'rgba(34,197,94,0.55)',  text: '#dcfce7', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 2L4 5.5v6.2c0 5.1 3.4 9.5 8 10.8 4.6-1.3 8-5.7 8-10.8V5.5L12 2z" fill="#f0fdf4"/><path d="M9 12l2 2 4-4" stroke="#15803d" stroke-width="2.2" stroke-linecap="round"/></svg>' },
    { min: 12,  name: 'Veterano',    desc: 'Cliente Veterano! Somou 12 ou mais cortes/serviços na barbearia.', bg: 'linear-gradient(135deg,#475569,#cbd5e1,#f8fafc)', border: '#e2e8f0', glow: 'rgba(203,213,225,0.5)', text: '#f1f5f9', fx: 'fx-shimmer', icon: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="9.5" r="5.5" fill="#1e293b" stroke="#ffffff" stroke-width="1.5"/><path d="M8.5 15.5L7 22l5-2.2L17 22l-1.5-6.5" fill="#38bdf8"/></svg>' },
    { min: 8,   name: 'Fiel',        desc: 'Cliente Fiel! Somou 8 ou mais cortes/serviços com a equipe.', bg: 'linear-gradient(135deg,#0f766e,#0284c7)',         border: '#7dd3fc', glow: 'rgba(56,189,248,0.45)', text: '#e0f2fe', fx: '', icon: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8" stroke="#e0f2fe" stroke-width="1.8"/><polygon points="12,6 15,12 12,18 9,12" fill="#fde047"/></svg>' },
    { min: 5,   name: 'Frequente',   desc: 'Cliente Frequente! Somou 5 ou mais cortes/serviços na barbearia.', bg: 'linear-gradient(135deg,#92400e,#d97706)',         border: '#fbbf24', glow: 'rgba(217,119,6,0.45)',  text: '#fde68a', fx: '', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M4 9l8-5 8 5-8 5-8-5zm0 5l8 5 8-5" stroke="#fef3c7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
    { min: 3,   name: 'Recruta',     desc: 'Cliente conquistou esta insígnia somando 3 ou mais cortes/serviços!', bg: 'linear-gradient(135deg,#9a3412,#ea580c)',         border: '#fdba74', glow: 'rgba(234,88,12,0.4)',   text: '#fed7aa', fx: '', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M5 14l7-5 7 5M5 19l7-5 7 5" stroke="#ffedd5" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
    { min: 1,   name: 'Estreante',   desc: 'Conquistou o selo de primeiro corte/serviço realizado na barbearia!', bg: 'linear-gradient(135deg,#0369a1,#0ea5e9)',         border: '#7dd3fc', glow: 'rgba(14,165,233,0.45)', text: '#bae6fd', fx: '', icon: '<svg viewBox="0 0 24 24" fill="none"><circle cx="7" cy="7.5" r="2.8" stroke="#f0f9ff" stroke-width="1.8"/><circle cx="7" cy="16.5" r="2.8" stroke="#f0f9ff" stroke-width="1.8"/><path d="M20 5L9.2 14.5M14.5 13.5L20 19M9.2 9.5L12.5 12" stroke="#f0f9ff" stroke-width="1.8" stroke-linecap="round"/></svg>' },
    { min: 0,   name: 'Novo',        desc: 'Novo cliente cadastrado — ainda nenhum corte ou serviço realizado.', bg: 'linear-gradient(135deg,#334155,#64748b)',         border: '#94a3b8', glow: 'rgba(148,163,184,0.25)',text: '#cbd5e1', fx: '', icon: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3z" fill="#e2e8f0"/></svg>' }
  ];

  function buildInsigniaHtmlV211(tier, visitsNum) {
    const style = `--rank-bg:${tier.bg};--rank-border:${tier.border};--rank-glow:${tier.glow};--rank-text:${tier.text};`;
    const actualV = typeof visitsNum === 'number' ? visitsNum : tier.min;
    return `<span class="client-insignia ${tier.fx}" style="${style}" data-insignia-key="${tier.name}" data-insignia-visits="${actualV}" title="Clique para ver detalhes da conquista ${tier.name}"><span class="ub-rank-frame">${tier.icon}</span><span>${tier.name}</span></span>`;
  }

  getClientInsignia = (visits) => {
    const n = Number(visits || 0);
    const tier = INSIGNIA_TIERS_V211.find((t) => n >= t.min) || INSIGNIA_TIERS_V211[INSIGNIA_TIERS_V211.length - 1];
    const style = `--rank-bg:${tier.bg};--rank-border:${tier.border};--rank-glow:${tier.glow};--rank-text:${tier.text};padding:3px 6px;`;
    return {
      cls: `${tier.fx}" style="${style}" data-insignia-key="${tier.name}" data-insignia-visits="${n}" title="Insígnia ${tier.name} — clique para ver detalhes e imprimir certificado`,
      label: `<span class="ub-rank-frame">${tier.icon}</span>`
    };
  };

  // Global click handler: clicking ANY insignia opens its achievement explanation + full client certificate print!
  document.addEventListener('click', (e) => {
    const badge = e.target.closest?.('[data-insignia-key]');
    if (!badge) return;
    e.stopPropagation();
    const key = badge.getAttribute('data-insignia-key');
    const vCount = Number(badge.getAttribute('data-insignia-visits') || 0);
    const rowTitle = badge.closest('.list-item')?.querySelector('.item-title')?.childNodes?.[0]?.textContent?.trim() || '';
    const clientName = badge.getAttribute('data-insignia-client') || rowTitle || 'Cliente VIP';
    const tier = INSIGNIA_TIERS_V211.find((t) => t.name === key);
    if (!tier) return;
    const earnedTiers = INSIGNIA_TIERS_V211.filter((t) => vCount >= t.min).reverse();
    const style = `--rank-bg:${tier.bg};--rank-border:${tier.border};--rank-glow:${tier.glow};--rank-text:${tier.text};`;
    if ($('detailModalTitle')) $('detailModalTitle').textContent = `🏆 Conquistas de ${clientName}`;
    if ($('detailModalBody')) {
      $('detailModalBody').innerHTML = `
        <div style="text-align:center;padding:12px 6px;">
          <div style="font-size:1.15rem;font-weight:900;color:#fde047;margin-bottom:4px;">${esc(clientName)}</div>
          <div style="display:inline-flex;transform:scale(1.8);margin:12px 0 18px;">
            <span class="client-insignia ${tier.fx}" style="${style}"><span class="ub-rank-frame">${tier.icon}</span><span>${tier.name}</span></span>
          </div>
          <p style="font-size:0.92rem;font-weight:700;margin:0 0 6px;color:#f8fafc;">${esc(tier.desc)}</p>
          <p class="muted" style="font-size:0.8rem;margin:0 0 12px;">Total de atendimentos: <strong>${vCount}</strong> · Conquistas desbloqueadas: <strong>${earnedTiers.length}</strong></p>
          <button type="button" id="btnPrintClientCertV73" class="btn btn-primary btn-sm">🖨 Imprimir Certificado de Conquistas</button>
        </div>`;
      const pBtn = $('btnPrintClientCertV73');
      if (pBtn) {
        pBtn.onclick = () => {
          const shopNm = (state.settings && state.settings.shop_name) || 'UltraBarber';
          const w = window.open('', '_blank', 'width=680,height=840');
          if (!w) return;
          w.document.write(`<html><head><title>Certificado de Conquistas — ${esc(clientName)}</title><style>body{font-family:system-ui,sans-serif;padding:28px;color:#0f172a;text-align:center}.box{border:3px double #ca8a04;border-radius:16px;padding:26px;max-width:560px;margin:0 auto}.cli{font-size:28px;font-weight:900;color:#0f172a;margin:10px 0 4px}.shop{font-size:14px;color:#64748b;text-transform:uppercase;letter-spacing:2px}.list{text-align:left;margin-top:18px;border-top:1px solid #e2e8f0;padding-top:14px}.row{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px dashed #e2e8f0}.ico{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:#0f172a;flex-shrink:0}.ico svg{width:18px;height:18px}</style></head><body><div class="box"><div class="shop">${esc(shopNm)} · Certificado Oficial de Insígnias</div><div class="cli">${esc(clientName)}</div><div style="font-size:13px;color:#475569;">Total de atendimentos registrados: <strong>${vCount}</strong></div><div class="list">${earnedTiers.map((et) => `<div class="row"><span class="ico">${et.icon}</span><div><strong style="font-size:14px;">${esc(et.name)}</strong><div style="font-size:12px;color:#475569;">${esc(et.desc)}</div></div></div>`).join('')}</div><div style="margin-top:18px;font-size:11px;color:#94a3b8;">Emitido em ${new Date().toLocaleDateString(window.UBMundo.local())} · UltraBarber</div></div></body></html>`);
          w.document.close();
          w.print();
        };
      }
    }
    openModal('modalDetail');
  });

  function renderInsigniasShowcaseV211() {
    const box = $('insigniasShowcaseBox');
    if (!box) return;
    if (!v21OwnerDesktopBypass) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const ordered = [...INSIGNIA_TIERS_V211].reverse();
    box.innerHTML = `
      <div class="insignias-showcase-title">
        <span>🏆 Prévia das 18 Insígnias (clique em qualquer uma para ver a mensagem da conquista!)</span>
      </div>
      <div class="insignias-showcase-grid">
        ${ordered.map((t) => buildInsigniaHtmlV211(t)).join('')}
      </div>`;
  }

  // V2.10 Seasonal Promo Automation (Natal 01-31/12, Ano Novo 01-31/01 + Fogos 01-07/01, Padrão 01/02-30/11)
  function startFireworksCanvasV210(canvas) {
    if (!canvas || canvas.dataset.fwRunning === '1') return;
    canvas.dataset.fwRunning = '1';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width || 220;
    const H = canvas.height || 72;
    const colors = ['#fde047', '#38bdf8', '#f472b6', '#34d399', '#fb923c', '#ffffff'];
    let sparks = [];
    function burst() {
      const cx = 24 + Math.random() * (W - 48);
      const cy = 14 + Math.random() * (H - 28);
      const col = colors[Math.floor(Math.random() * colors.length)];
      for (let i = 0; i < 18; i++) {
        const ang = (Math.PI * 2 * i) / 18 + (Math.random() * 0.25);
        const spd = 0.65 + Math.random() * 1.45;
        sparks.push({ x: cx, y: cy, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, alpha: 1, col, r: 1.3 + Math.random() * 1.1 });
      }
    }
    burst();
    let tickCount = 0;
    function frame() {
      ctx.clearRect(0, 0, W, H);
      tickCount++;
      if (tickCount % 38 === 0) burst();
      sparks = sparks.filter((s) => s.alpha > 0.04);
      for (const s of sparks) {
        s.x += s.vx;
        s.y += s.vy;
        s.vy += 0.018;
        s.alpha *= 0.945;
        ctx.globalAlpha = s.alpha;
        ctx.fillStyle = s.col;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function initSeasonalHomePromoV210() {
    const pill = $('hppPill');
    const nyBox = $('hppNewYearCenter');
    const nyYear = $('hppNewYearYear');
    if (!pill) return;
    const now = new Date();
    const m = now.getMonth() + 1; // 1..12
    const d = now.getDate();      // 1..31
    const y = now.getFullYear();

    // Strict automatic calendar rules (same on desktop and production):
    if (m === 12) {
      pill.textContent = '🎄 OFERTA ESPECIAL DE NATAL · ATÉ 25% OFF';
      nyBox?.classList.add('hidden');
    } else if (m === 1) {
      pill.textContent = '✨ OFERTA ESPECIAL DE ANO NOVO · ATÉ 25% OFF';
      if (d <= 7) {
        if (nyYear) nyYear.textContent = `Feliz ${y}`;
        nyBox?.classList.remove('hidden');
        startFireworksCanvasV210($('hppFireworksCanvas'));
      } else {
        nyBox?.classList.add('hidden');
      }
    } else {
      pill.textContent = '⚡ OFERTA ESPECIAL · ATÉ 25% OFF';
      nyBox?.classList.add('hidden');
    }
  }

  // V2.12: Support Integer-Only Input + Dedicated Plan Checkout Modal (Fixed Prices & Cycles!)
  if ($('setShopName')) $('setShopName').maxLength = 28;
  $('supportAmount')?.addEventListener('input', () => {
    const raw = String($('supportAmount').value || '').replace(/\D/g, '').replace(/^0+/, '').slice(0, 7);
    const num = parseInt(raw || '0', 10);
    $('supportAmount').value = num > 1000000 ? '1000000' : raw;
  });
  document.querySelectorAll('[data-support-int]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.getAttribute('data-support-int');
      if (v === 'free') {
        if ($('supportAmount')) { $('supportAmount').value = ''; $('supportAmount').focus(); }
      } else {
        const n = parseInt(v, 10) || 10;
        if ($('supportAmount')) $('supportAmount').value = String(n);
        generateSupportPix(n * 100, 'APOIO');
      }
    });
  });

  let _chkPlan = { id: 'pro', name: 'Barbearia Pro', monthlyCents: 2990, cycle: 'monthly' };
  function computePlanCheckoutCents() {
    const mCents = Number(_chkPlan.monthlyCents || 2990);
    if (_chkPlan.cycle === 'semiannual') {
      const discMonthly = Math.round(mCents * 0.90);
      return { months: 6, discountPct: 10, monthlyCents: discMonthly, totalCents: discMonthly * 6 };
    }
    if (_chkPlan.cycle === 'annual') {
      const discMonthly = Math.round(mCents * 0.82);
      return { months: 12, discountPct: 18, monthlyCents: discMonthly, totalCents: discMonthly * 12 };
    }
    return { months: 1, discountPct: 0, monthlyCents: mCents, totalCents: mCents };
  }
  function renderPlanCheckoutSummary() {
    const calc = computePlanCheckoutCents();
    if ($('planCheckoutTitle')) $('planCheckoutTitle').textContent = `👑 Ativar ${_chkPlan.name}`;
    document.querySelectorAll('[data-checkout-cycle]').forEach((x) => {
      x.classList.toggle('is-active', x.getAttribute('data-checkout-cycle') === _chkPlan.cycle);
    });
    const cycleInfo = calc.months === 1
      ? `<strong>Mensal (cobrança integral no ato · sem parcelamento):</strong> no <strong>Cartão</strong> cobra ${fmtMoney(calc.totalCents)} agora e renova automaticamente a cada 30 dias. No <strong>Pix</strong>, pagamento avulso de 1 mês (30 dias).`
      : `<strong>Plano ${calc.months} meses (${calc.discountPct}% OFF · equiv. ${fmtMoney(calc.monthlyCents)}/mês):</strong> cobrança única e integral de <strong>${fmtMoney(calc.totalCents)} no ato (à vista, sem parcelamento)</strong>. Não cobra todo mês — renova com nova cobrança única somente ao fim dos ${calc.months} meses.`;
    if ($('planCheckoutSummary')) {
      $('planCheckoutSummary').innerHTML = `
        <div style="font-size:0.82rem;color:#cbd5e1;margin-bottom:4px;">Plano selecionado: <strong style="color:#fde047;">${esc(_chkPlan.name)}</strong></div>
        <div style="font-size:1.35rem;font-weight:900;color:#7dd3fc;margin:4px 0;">Valor fixo: ${fmtMoney(calc.totalCents)} ${calc.months === 1 ? '/ mês' : `(único · ${calc.months} meses)`}</div>
        <div style="font-size:0.78rem;color:#94a3b8;">${cycleInfo}</div>`;
    }
    if ($('btnCheckoutCard')) {
      $('btnCheckoutCard').textContent = calc.months === 1
        ? '💳 Cartão (Mensal Recorrente)'
        : `💳 Cartão (${calc.months} Meses · Renova só no fim)`;
    }
    if ($('btnCheckoutPix')) {
      $('btnCheckoutPix').textContent = calc.months === 1
        ? '⚡ Pix Avulso (1 Mês)'
        : `⚡ Pix à Vista (${calc.months} Meses · ${calc.discountPct}% OFF)`;
    }
    $('checkoutPixResult')?.classList.add('hidden');
  }
  window.__ubOpenPlanCheckout = (planObj) => {
    _chkPlan = {
      id: planObj.id || 'pro',
      name: planObj.name || 'Barbearia Pro',
      monthlyCents: Number(planObj.monthlyCents || 2990),
      cycle: planObj.cycle || 'monthly'
    };
    renderPlanCheckoutSummary();
    openModal('modalPlanCheckout');
  };
  document.querySelectorAll('[data-checkout-cycle]').forEach((b) => {
    b.addEventListener('click', () => {
      _chkPlan.cycle = b.getAttribute('data-checkout-cycle') || 'monthly';
      renderPlanCheckoutSummary();
    });
  });
  $('btnCheckoutCard')?.addEventListener('click', () => {
    const calc = computePlanCheckoutCents();
    showToast(`Cartão Recorrente (${_chkPlan.name} · ${fmtMoney(calc.totalCents)}): será ativado automaticamente na integração de gateway de produção. Por enquanto, você pode ativar via Pix Oficial abaixo!`);
  });
  $('btnCheckoutPix')?.addEventListener('click', async () => {
    const calc = computePlanCheckoutCents();
    try {
      const label = `${String(_chkPlan.id || 'PLANO').toUpperCase()}${calc.months}M`.slice(0, 15);
      const r = await api('/api/pix/support', { method: 'POST', body: JSON.stringify({ amount_cents: calc.totalCents, label }) });
      if ($('chkQrSvg')) $('chkQrSvg').innerHTML = r.qr_svg || '';
      if ($('chkBrCode')) $('chkBrCode').textContent = r.br_code || '';
      $('checkoutPixResult')?.classList.remove('hidden');
      showToast(`✓ QR Pix Oficial gerado no valor exato de ${fmtMoney(calc.totalCents)}!`);
    } catch (err) {
      showToast(err.message || 'Erro ao gerar Pix do plano.', true);
    }
  });
  $('btnCopyCheckoutPix')?.addEventListener('click', async () => {
    const code = $('chkBrCode')?.textContent || '';
    if (!code) return;
    try { await navigator.clipboard.writeText(code); showToast('✓ Pix Copia e Cola do plano copiado!'); } catch {}
  });

  // V3.1.0: Top 3 Clients Podium — Estilo Nexus Quadradinho (1º Diamante pulsante+raios no centro, 2º Ouro esq, 3º Prata dir, fogos)
  let _topClientsData = null;
  let _topPeriod = 'month';
  let _topMetric = 'active';
  function renderTopClientsPodiumV30() {
    const card = $('topClientsPodiumCard');
    if (!card || !_topClientsData) return;
    const key = `${_topPeriod}_${_topMetric}`;
    const list = _topClientsData[key] || [];
    const localAvatars = JSON.parse(localStorage.getItem('ub_client_avatars') || '{}');
    const clientMap = new Map((state.clients || []).map((cl) => [cl.id, cl]));
    const medals = [
      { cls: 'rank-1', label: '1º LUGAR · 💎 DIAMANTE', stars: '★★★★★', tag: '🏆 Campeão', defaultImg: '/podium-crown-1st.jpg' },
      { cls: 'rank-2', label: '2º LUGAR · 👑 OURO', stars: '★★★★★', tag: '🔥 Destaque', defaultImg: '/podium-trophy-2nd.jpg' },
      { cls: 'rank-3', label: '3º LUGAR · 🥈 PRATA', stars: '★★★★☆', tag: '⭐ Fiel', defaultImg: '/podium-trophy-3rd.jpg' }
    ];
    // Always fill 3 podium slots (real top clients first; fill remaining slots with other clients or clean podium slots)
    const podiumList = list.slice(0, 3);
    const usedIds = new Set(podiumList.map((x) => x.id));
    if (podiumList.length < 3) {
      for (const cl of (state.clients || [])) {
        if (podiumList.length >= 3) break;
        if (!usedIds.has(cl.id)) {
          usedIds.add(cl.id);
          podiumList.push({ id: cl.id, name: cl.name, notes: cl.notes || 'Corte & Barba', period_visits: Number(cl.total_visits || 0), period_spent_cents: 0, avatar_data_url: cl.avatar_data_url || '' });
        }
      }
    }
    const demoFillers = [
      { id: 0, name: 'Lucas Ferreira', notes: 'Degradê Navalhado + Barba', period_visits: 12, period_spent_cents: 78000, _placeholder: !v21OwnerDesktopBypass },
      { id: 0, name: 'Rafael Mendes', notes: 'Combo VIP + Sobrancelha', period_visits: 8, period_spent_cents: 52000, _placeholder: !v21OwnerDesktopBypass },
      { id: 0, name: 'Bruno Oliveira', notes: 'Corte Social Tesoura', period_visits: 5, period_spent_cents: 27500, _placeholder: !v21OwnerDesktopBypass }
    ];
    while (podiumList.length < 3) {
      const slotIdx = podiumList.length;
      if (v21OwnerDesktopBypass) {
        podiumList.push(demoFillers[slotIdx]);
      } else {
        podiumList.push({ id: 0, name: `${slotIdx + 1}º Lugar Disponível`, notes: 'Aguardando atendimentos', period_visits: 0, period_spent_cents: 0, _placeholder: true });
      }
    }
    card.classList.remove('hidden');
    card.innerHTML = `
      <canvas class="tcp-fireworks-canvas" id="tcpFireworksCanvas" aria-hidden="true"></canvas>
      <div class="tcp-head">
        <div class="tcp-title">TOP 3 CLIENTES</div>
        <div class="tcp-controls">
          <button type="button" class="btn btn-sm ${_topPeriod === 'month' ? 'btn-primary' : ''}" data-tcp-period="month">Do Mês</button>
          <button type="button" class="btn btn-sm ${_topPeriod === 'year' ? 'btn-primary' : ''}" data-tcp-period="year">Do Ano</button>
          <button type="button" class="btn btn-sm ${_topMetric === 'active' ? 'btn-primary' : ''}" data-tcp-metric="active">Mais Ativos</button>
          <button type="button" class="btn btn-sm ${_topMetric === 'spend' ? 'btn-primary' : ''}" data-tcp-metric="spend">Maior Investimento</button>
        </div>
      </div>
      <div class="tcp-grid">${podiumList.map((c, i) => {
        const m = medals[i] || medals[2];
        const fullCli = clientMap.get(c.id) || {};
        const cutStyle = (c.notes || fullCli.notes || 'Corte & Barba Clássico').trim();
        const visits = Number(c.period_visits || 0);
        const totalVisits = Number(fullCli.total_visits || visits);
        const ins = getClientInsignia(totalVisits);
        const avSrc = (c.id ? (localAvatars[c.id] || c.avatar_data_url) : '') || m.defaultImg;
        const isEmblem = !(c.id && (localAvatars[c.id] || c.avatar_data_url));
        const avHtml = `<img src="${avSrc}" class="tcp-avatar ${isEmblem ? 'tcp-avatar-emblem' : ''}" alt="${esc(c.name)}">`;
        const isCompactName = String(c.name || '').length > 15;
        const statText = _topMetric === 'spend'
          ? '👑 Destaque Investimento'
          : `✂ ${visits} ${visits === 1 ? 'atendimento' : 'atendimentos'}`;
        return `<div class="tcp-card ${m.cls}" ${c.id ? `data-cli-history="${c.id}"` : ''} title="${c.id ? `Ver histórico de ${esc(c.name)}` : esc(c.name)}">
          ${i === 0 ? '<canvas class="tcp-electric-aura" id="tcpElectricAuraCanvas" aria-hidden="true"></canvas>' : ''}
          <div class="tcp-card-body">
            <div class="tcp-badge">${m.label}</div>
            ${avHtml}
            <div class="tcp-name ${isCompactName ? 'is-compact' : ''}">${esc(c.name)}</div>
            <div class="tcp-cut">✂ ${esc(cutStyle)}</div>
            <div class="tcp-stars" aria-label="Avaliação">${m.stars}</div>
            <div class="tcp-insignias">
              <span class="client-insignia ${ins.cls}">${ins.label}</span>
              <span class="tcp-insig-pill">${esc(m.tag)}</span>
            </div>
            <div class="tcp-stat">${statText}</div>
          </div>
        </div>`;
      }).join('')}</div>`;
    card.querySelectorAll('[data-tcp-period]').forEach((b) => b.addEventListener('click', () => { _topPeriod = b.dataset.tcpPeriod; renderTopClientsPodiumV30(); }));
    card.querySelectorAll('[data-tcp-metric]').forEach((b) => b.addEventListener('click', () => { _topMetric = b.dataset.tcpMetric; renderTopClientsPodiumV30(); }));
    startPodiumElectricAuraV328();
    startPodiumFireworksV328();
  }
  let _tcpFwRaf = null;
  function startPodiumFireworksV328() {
    if (_tcpFwRaf) { cancelAnimationFrame(_tcpFwRaf); _tcpFwRaf = null; }
    const cv = $('tcpFireworksCanvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const rockets = [];
    const sparks = [];
    const colors = ['#fde047', '#38bdf8', '#f59e0b', '#f472b6', '#ffffff'];
    let lastLaunch = 0;

    function launchRocket(W, H) {
      rockets.push({
        x: W * (0.1 + Math.random() * 0.8),
        y: H * (0.65 + Math.random() * 0.25),
        vx: (Math.random() - 0.5) * 1.1,
        vy: -(3.2 + Math.random() * 2.2),
        targetY: H * (0.1 + Math.random() * 0.28),
        color: colors[Math.floor(Math.random() * colors.length)]
      });
    }

    function explode(x, y, color) {
      const n = 18 + Math.floor(Math.random() * 10);
      for (let i = 0; i < n; i++) {
        const ang = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.25;
        const spd = 0.9 + Math.random() * 2.4;
        sparks.push({ x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, life: 1, decay: 0.016 + Math.random() * 0.014, color });
      }
    }

    function tick(ts) {
      if (!document.body.contains(cv)) { _tcpFwRaf = null; return; }
      const W = cv.clientWidth || 720;
      const H = cv.clientHeight || 420;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      ctx.clearRect(0, 0, W, H);
      if (ts - lastLaunch > 950 && rockets.length < 4) {
        launchRocket(W, H);
        lastLaunch = ts;
      }
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.x += r.vx; r.y += r.vy;
        ctx.beginPath();
        ctx.moveTo(r.x, r.y);
        ctx.lineTo(r.x - r.vx * 3, r.y - r.vy * 3);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (r.y <= r.targetY) {
          explode(r.x, r.y, r.color);
          rockets.splice(i, 1);
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.x += s.vx; s.y += s.vy; s.vy += 0.03; s.vx *= 0.985; s.life -= s.decay;
        if (s.life <= 0) { sparks.splice(i, 1); continue; }
        ctx.globalAlpha = s.life;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      _tcpFwRaf = requestAnimationFrame(tick);
    }
    _tcpFwRaf = requestAnimationFrame(tick);
  }
  let _tcpAuraTimer = null;
  function startPodiumElectricAuraV328() {
    if (_tcpAuraTimer) { clearInterval(_tcpAuraTimer); _tcpAuraTimer = null; }
    const cv = $('tcpElectricAuraCanvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const drawSparks = () => {
      if (!document.body.contains(cv)) { clearInterval(_tcpAuraTimer); _tcpAuraTimer = null; return; }
      const W = cv.clientWidth || 298;
      const H = cv.clientHeight || 328;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      ctx.clearRect(0, 0, W, H);
      // Draw subtle crackling electric arcs peeking just out of the left, right & top edges behind the card
      const pad = 16;
      const drawArc = (x1, y1, x2, y2, jitter, color, width) => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        const steps = 6;
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const mx = x1 + (x2 - x1) * t + (Math.random() - 0.5) * jitter;
          const my = y1 + (y2 - y1) * t + (Math.random() - 0.5) * jitter;
          ctx.lineTo(mx, my);
        }
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 10;
        ctx.stroke();
      };
      // 3-4 short subtle crackling sparks along left & right edges
      const count = 3 + Math.floor(Math.random() * 2);
      for (let k = 0; k < count; k++) {
        const isLeft = k % 2 === 0;
        const edgeX = isLeft ? pad : W - pad;
        const outX = isLeft ? pad - (6 + Math.random() * 9) : W - pad + (6 + Math.random() * 9);
        const yStart = pad + 24 + Math.random() * (H - pad * 2 - 70);
        const yEnd = yStart + 28 + Math.random() * 44;
        drawArc(edgeX, yStart, outX, (yStart + yEnd) / 2, 7, 'rgba(56, 189, 248, 0.72)', 2.4);
        drawArc(outX, (yStart + yEnd) / 2, edgeX, yEnd, 6, 'rgba(224, 242, 254, 0.92)', 1.2);
      }
    };
    drawSparks();
    _tcpAuraTimer = setInterval(drawSparks, 120);
  }
  async function loadTopClientsPodiumV30() {
    try {
      const r = await api('/api/clients/top');
      if (r && r.ok) { _topClientsData = r; renderTopClientsPodiumV30(); }
    } catch {}
  }

  // V3.0.0: Google Play Billing Policy Compliance inside Android TWA (keeps chair Pix 100% active!)
  function applyTwaPlayBillingComplianceV30() {
    if (location.search.includes('twa=1') || (document.referrer && document.referrer.startsWith('android-app://'))) {
      localStorage.setItem('ub_twa_mode', '1');
    }
    const isTwa = localStorage.getItem('ub_twa_mode') === '1' && !v21OwnerDesktopBypass;
    if (!isTwa) return;
    document.body.classList.add('is-twa-mode');
    $('homePlanPromoBanner')?.classList.add('hidden');
    $('btnSupport')?.classList.add('hidden');
    $('modularSimulatorCard')?.classList.add('hidden');
    document.querySelectorAll('#plansGrid [data-checkout-plan], #plansGrid [data-open-support-only]').forEach((b) => {
      b.classList.add('hidden');
    });
  }

  // V3.0.0: Remote Version Control & Progressive Forced Update Gate (30d soft -> 90d hard lock)
  function cmpSemverV30(a, b) {
    const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  }
  async function checkVersionPolicyV30() {
    try {
      const pol = await api('/api/app/version-policy');
      if (!pol || !pol.ok) return;
      const clientVer = localStorage.getItem('ub_installed_ver') || _knownServerVer || pol.latest_version;
      if (!localStorage.getItem('ub_installed_ver')) localStorage.setItem('ub_installed_ver', clientVer);
      if (cmpSemverV30(clientVer, pol.latest_version) < 0) {
        if (!localStorage.getItem('ub_outdated_since')) localStorage.setItem('ub_outdated_since', String(Date.now()));
      } else {
        localStorage.removeItem('ub_outdated_since');
        localStorage.setItem('ub_installed_ver', pol.latest_version);
      }
      const outdatedSince = Number(localStorage.getItem('ub_outdated_since') || 0);
      const daysOutdated = outdatedSince ? Math.floor((Date.now() - outdatedSince) / 86400000) : 0;
      const mustBlock = Boolean(pol.maintenance_lock) || cmpSemverV30(clientVer, pol.min_supported_version) < 0 || daysOutdated >= (pol.grace_days_hard || 90);
      if (mustBlock && !v21OwnerDesktopBypass) {
        if ($('forcedUpdateMsg')) $('forcedUpdateMsg').textContent = pol.maintenance_message || 'Atualize o UltraBarber para continuar usando.';
        $('forcedUpdateGate')?.classList.remove('hidden');
      } else if (daysOutdated >= (pol.grace_days_soft || 30)) {
        const left = Math.max(1, (pol.grace_days_hard || 90) - daysOutdated);
        showToast(`🔄 Nova versão ${pol.latest_version} disponível! Atualize em até ${left} dia(s) para continuar usando sem interrupção.`);
      }
    } catch {}
  }
  $('btnApplyForcedUpdate')?.addEventListener('click', async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map((k) => caches.delete(k)));
      }
      localStorage.removeItem('ub_outdated_since');
      localStorage.removeItem('ub_installed_ver');
    } catch {}
    location.reload();
  });

  // V3.0.0: LGPD & Google Play Mandatory In-App Account Deletion
  $('btnDeleteAccountLgpd')?.addEventListener('click', async () => {
    const ok = await window.ubDialog.confirm('ATENÇÃO (LGPD): Deseja excluir PERMANENTEMENTE sua conta e todos os dados da barbearia? Esta ação não pode ser desfeita.');
    if (!ok) return;
    const pwd = v21OwnerDesktopBypass ? '' : ((await window.ubDialog.prompt('Digite sua senha atual para confirmar a exclusão definitiva:', '', { secret: true })) || '');
    if (!v21OwnerDesktopBypass && !pwd) return;
    try {
      await api('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ password: pwd }) });
      showToast('Conta e dados excluídos definitivamente conforme a LGPD.');
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      showToast(err.message || 'Não foi possível excluir a conta.', true);
    }
  });

  // V3.1.0: Nexus Self-Healing Auto-Reconnect Connector (Multi-Path Heartbeat + Offline Queue + Auto-Update)
  function startNexusResilientConnectorV31() {
    if (window.__ubResilientStarted) return;
    window.__ubResilientStarted = true;
    const endpoints = Array.from(new Set([window.location.origin, 'https://ultrabarber-oficial.vercel.app']));
    let retryDelay = 30000;

    async function flushOfflineQueue() {
      try {
        const q = JSON.parse(localStorage.getItem('ub_offline_queue') || '[]');
        if (!q.length) { _ubSyncBarrierActive = false; updateOfflineBannerV79(); return; }
        _ubSyncBarrierActive = true;
        updateOfflineBannerV79();
        // Sort FIFO chronologically; Sede validates last on same-timestamp conflicts
        q.sort((a, b) => String(a.recorded_at || '').localeCompare(String(b.recorded_at || '')) || (a.origin_scope === 'sede' ? 1 : -1));
        const remaining = [];
        let syncedCount = 0;
        for (const item of q) {
          try {
            const r = await fetch(item.path, {
              method: item.method || 'POST',
              credentials: 'same-origin',
              headers: {
                'Content-Type': 'application/json',
                'X-Idempotency-Key': String(item.id || ''),
                'X-Offline-Recorded-At': String(item.recorded_at || ''),
                'X-Offline-Origin': String(item.origin_scope || 'sede')
              },
              body: JSON.stringify(item.body || {})
            });
            if (r.ok || r.status === 409) syncedCount++;
            else remaining.push(item);
          } catch {
            remaining.push(item);
          }
        }
        localStorage.setItem('ub_offline_queue', JSON.stringify(remaining));
        // Brief reconciliation delay before unlocking edits so Sede/Filiais & public slots reflect all synced changes
        await new Promise((res) => setTimeout(res, 1200));
        _ubSyncBarrierActive = false;
        updateOfflineBannerV79();
        if (syncedCount > 0) {
          showToast(`✅ Conexão restabelecida — ${syncedCount} operação(ões) offline sincronizadas (horários e filiais atualizados)!`);
          if (typeof refreshAll === 'function') refreshAll().catch(() => {});
        }
      } catch {
        _ubSyncBarrierActive = false;
        updateOfflineBannerV79();
      }
    }

    async function pulseNexusBase() {
      let connected = false;
      for (const base of endpoints) {
        try {
          const url = base === window.location.origin ? '/api/nexus/heartbeat' : `${base}/api/nexus/heartbeat`;
          const r = await fetch(url, { cache: 'no-store' });
          if (r.ok) {
            const data = await r.json();
            if (data && data.ok) {
              connected = true;
              localStorage.setItem('ub_last_nexus_sync', new Date().toISOString());
              retryDelay = 45000;
              await flushOfflineQueue();
              checkVersionPolicyV30();
              if ('serviceWorker' in navigator) {
                navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((rg) => rg.update().catch(() => {}))).catch(() => {});
              }
              break;
            }
          }
        } catch {}
      }
      if (!connected) {
        retryDelay = Math.min(300000, Math.round(retryDelay * 1.5));
      }
      setTimeout(pulseNexusBase, retryDelay);
    }

    window.addEventListener('online', () => {
      updateOfflineBannerV79();
      retryDelay = 15000;
      pulseNexusBase();
    });
    window.addEventListener('offline', () => {
      updateOfflineBannerV79();
    });
    updateOfflineBannerV79();
    setTimeout(pulseNexusBase, 15000);
  }

  // V3.2.0: Strict Brazilian CPF/CNPJ/Email(CapsLock)/Phone/UUID Pix Validator (blocks invalid submits!)
  function isValidBrCpf(raw) {
    const d = String(raw || '').replace(/\D/g, '');
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    let s = 0;
    for (let i = 0; i < 9; i++) s += parseInt(d[i], 10) * (10 - i);
    let r = (s * 10) % 11; if (r === 10) r = 0;
    if (r !== parseInt(d[9], 10)) return false;
    s = 0;
    for (let i = 0; i < 10; i++) s += parseInt(d[i], 10) * (11 - i);
    r = (s * 10) % 11; if (r === 10) r = 0;
    return r === parseInt(d[10], 10);
  }
  function isValidBrCnpj(raw) {
    const d = String(raw || '').replace(/\D/g, '');
    if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
    const calc = (len) => {
      let s = 0, pos = len - 7;
      for (let i = len; i >= 1; i--) {
        s += parseInt(d[len - i], 10) * pos--;
        if (pos < 2) pos = 9;
      }
      const res = s % 11;
      return res < 2 ? 0 : 11 - res;
    };
    return calc(12) === parseInt(d[12], 10) && calc(13) === parseInt(d[13], 10);
  }
  function validateStrictPixKeyV32(type, val) {
    const v = String(val || '').trim();
    if (!v) return { ok: true }; // optional field
    if (type === 'cpf') {
      if (!isValidBrCpf(v)) return { ok: false, msg: 'CPF inválido (verifique dígitos ou sequência repetida). Preencha corretamente ou deixe em branco.' };
    } else if (type === 'cnpj') {
      if (!isValidBrCnpj(v)) return { ok: false, msg: 'CNPJ inválido (14 dígitos reais). Preencha corretamente ou deixe em branco.' };
    } else if (type === 'email') {
      if (/[A-Z]/.test(v)) return { ok: false, msg: 'Verifique o Caps Lock — digite o e-mail Pix tudo em letras minúsculas.' };
      if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return { ok: false, msg: 'E-mail Pix inválido. Preencha corretamente ou deixe em branco.' };
    } else if (type === 'phone') {
      const d = v.replace(/\D/g, '');
      if (d.length < 10 || d.length > 11 || /^(\d)\1+$/.test(d)) return { ok: false, msg: 'Telefone Pix inválido (DDD + 8 ou 9 dígitos). Preencha corretamente ou deixe em branco.' };
    } else if (type === 'random') {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return { ok: false, msg: 'Chave Aleatória inválida (formato UUID 36 caracteres). Preencha corretamente ou deixe em branco.' };
    }
    return { ok: true };
  }
  $('barberForm')?.addEventListener('submit', (e) => {
    const check = validateStrictPixKeyV32($('barberPixType')?.value || 'cpf', $('barberPix')?.value || '');
    if (!check.ok) { e.preventDefault(); e.stopImmediatePropagation(); $('barberPix')?.classList.add('is-invalid'); showToast(check.msg, true); return; }
    $('barberPix')?.classList.remove('is-invalid');
    const bCpf = ($('barberCpf')?.value || '').trim();
    if (bCpf && !isValidBrCpf(bCpf)) { e.preventDefault(); e.stopImmediatePropagation(); $('barberCpf')?.classList.add('is-invalid'); showToast('CPF do barbeiro inválido. Corrija ou deixe em branco.', true); return; }
    $('barberCpf')?.classList.remove('is-invalid');
  }, true);
  $('settingsForm')?.addEventListener('submit', (e) => {
    const raw = String($('setPixKey')?.value || '').trim();
    if (!raw) return;
    const firstKey = raw.split(';')[0].trim();
    const check = validateStrictPixKeyV32($('setPixType')?.value || 'cpf', firstKey);
    if (!check.ok) { e.preventDefault(); e.stopImmediatePropagation(); $('setPixKey')?.classList.add('is-invalid'); showToast(check.msg, true); }
    else $('setPixKey')?.classList.remove('is-invalid');
  }, true);

  // V3.2.0: Strict 6-Month Rolling Date Bounds on Block Form (#blockStart today..+6m, #blockEnd start..+6m)
  function applyBlockDateBoundsV32() {
    const sEl = $('blockStart'), eEl = $('blockEnd');
    if (!sEl || !eEl) return;
    const fmtDT = (d) => {
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    const now = new Date();
    const todayMin = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0);
    const maxStart = new Date(todayMin); maxStart.setMonth(maxStart.getMonth() + 6);
    sEl.min = fmtDT(todayMin);
    sEl.max = fmtDT(maxStart);
    const syncEndBounds = () => {
      const base = sEl.value ? new Date(sEl.value) : todayMin;
      if (isNaN(base.getTime())) return;
      const maxEnd = new Date(base); maxEnd.setMonth(maxEnd.getMonth() + 6);
      eEl.min = fmtDT(base);
      eEl.max = fmtDT(maxEnd);
    };
    syncEndBounds();
    sEl.addEventListener('change', syncEndBounds);
    $('blockForm')?.addEventListener('submit', (e) => {
      const d1 = new Date(sEl.value), d2 = new Date(eEl.value);
      if (isNaN(d1.getTime()) || isNaN(d2.getTime()) || d1 < todayMin || d1 > maxStart) {
        e.preventDefault(); e.stopImmediatePropagation();
        showToast('A data de início do bloqueio deve estar entre hoje e no máximo 6 meses à frente.', true);
        return;
      }
      const maxEndForD1 = new Date(d1); maxEndForD1.setMonth(maxEndForD1.getMonth() + 6);
      if (d2 <= d1 || d2 > maxEndForD1) {
        e.preventDefault(); e.stopImmediatePropagation();
        showToast('A data de fim deve ser após o início e no máximo 6 meses depois do início.', true);
      }
    }, true);
  }

  // V3.2.3: Styled Internal Mini-Dialog (NEVER uses native browser window.confirm / window.alert!)
  function showUbMiniDialog({ title = 'Confirmar', message = '', confirmText = 'Confirmar', cancelText = 'Voltar', alertOnly = false }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'ub-mini-confirm-backdrop';
      wrap.innerHTML = `
        <div class="ub-mini-confirm-box" role="dialog" aria-modal="true">
          <div class="ub-mini-confirm-head">
            <strong>${esc(title)}</strong>
            <button type="button" class="btn btn-sm btn-ghost" data-mini-cancel="1" aria-label="Fechar">✕</button>
          </div>
          <div class="ub-mini-confirm-body">${esc(message)}</div>
          <div class="ub-mini-confirm-actions">
            ${alertOnly ? '' : `<button type="button" class="btn btn-sm" data-mini-cancel="1">${esc(cancelText)}</button>`}
            <button type="button" class="btn btn-sm btn-primary" data-mini-ok="1">${esc(confirmText)}</button>
          </div>
        </div>`;
      const finish = (val) => { wrap.remove(); resolve(val); };
      wrap.addEventListener('click', (ev) => { if (ev.target === wrap) finish(false); });
      wrap.querySelectorAll('[data-mini-cancel]').forEach((b) => b.addEventListener('click', () => finish(false)));
      wrap.querySelector('[data-mini-ok]')?.addEventListener('click', () => finish(true));
      document.body.appendChild(wrap);
    });
  }

  function countGlobalOverdueOpenV323() {
    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return (state.appointments || []).filter((a) => {
      const st = String(a.status || 'agendado').toLowerCase();
      if (st === 'concluido' || st === 'cancelado') return false;
      const dt = String(a.scheduled_at || '').slice(0, 10);
      if (!dt) return false;
      if (dt < todayStr) return true;
      if (dt > todayStr) return false;
      const hm = String(a.scheduled_at || '').slice(11, 16) || '00:00';
      const [hh, mm] = hm.split(':').map((x) => parseInt(x, 10) || 0);
      return nowMin > (hh * 60 + mm + Number(a.duration_min || 40));
    }).length;
  }

  $('apptForm')?.addEventListener('submit', async (e) => {
    const overdueTotal = countGlobalOverdueOpenV323();
    if (overdueTotal >= 5) {
      e.preventDefault();
      e.stopImmediatePropagation();
      await showUbMiniDialog({
        title: '⚠️ Limite de 5 Atendimentos Encerrados',
        message: `Você tem ${overdueTotal} atendimentos já encerrados sem finalização ou cancelamento. Finalize ou cancele os atendimentos anteriores (deixando no máximo 4 em aberto) para liberar novos agendamentos.`,
        confirmText: 'OK, Entendi',
        alertOnly: true
      });
    }
  }, true);

  // V3.2.2: Global 4-Digit Year Clamp on ALL date & datetime-local inputs across EVERY tab!
  function enforceGlobal4DigitDateBoundsV322() {
    const now = new Date();
    const minY = now.getFullYear() - 2;
    const maxY = now.getFullYear() + 1;
    const pad = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    document.querySelectorAll('input[type="date"], input[type="datetime-local"]').forEach((inp) => {
      if (inp.dataset.v322DateBound === '1') return;
      inp.dataset.v322DateBound = '1';
      const isDT = inp.type === 'datetime-local';
      if (!inp.min || inp.min.startsWith('2020')) inp.min = isDT ? `${minY}-01-01T00:00` : `${minY}-01-01`;
      if (!inp.max || inp.max.startsWith('2099')) inp.max = isDT ? `${maxY}-12-31T23:59` : `${maxY}-12-31`;
      const clampVal = () => {
        const v = String(inp.value || '');
        if (!v) return;
        const m = v.match(/^(\d+)-(\d{2})-(\d{2})(.*)$/);
        if (!m) return;
        let yr = parseInt(m[1], 10);
        if (m[1].length > 4 || yr < minY || yr > maxY) {
          yr = Math.min(maxY, Math.max(minY, now.getFullYear()));
          inp.value = `${yr}-${m[2]}-${m[3]}${m[4] || ''}`;
          showToast(`Ano inválido ajustado automaticamente (permitido entre ${minY} e ${maxY}).`, true);
        }
      };
      inp.addEventListener('change', clampVal);
      inp.addEventListener('blur', clampVal);
      if (inp.id === 'daySvcDate' && !inp.value) inp.value = todayStr;
    });
  }

  // V3.2.2: Day Services & Appointments Queue (Real-Time Interval Status + Overdue Pulse + Anti-Pileup Lock!)
  let _daySvcTab = 'active';
  let _daySvcDateStr = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
  function getDemoDayQueueV32() {
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const todayIso = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const sameDayTime = (minOfDay) => {
      const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(minOfDay)));
      return `${todayIso}T${p(Math.floor(clamped / 60))}:${p(clamped % 60)}`;
    };
    const bId = state.barbers?.[0]?.id || 1;
    const sId = state.services?.[0]?.id || 1;
    // Spread 6 future items cleanly inside remaining minutes of TODAY (even late at night!)
    const remMin = Math.max(40, (23 * 60 + 50) - (nowMin + 25));
    const stepF = Math.min(35, Math.max(6, Math.floor(remMin / 7)));
    return [
      // 7 Concluídos aguardando finalizar (100% no dia de hoje antes do horário atual)
      { id: -101, _demo: true, client_name: 'Lucas Ferreira', client_total_visits: 32, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Degradê + Barba', service_id: sId, service_price_cents: 6500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 310), status: 'agendado' },
      { id: -105, _demo: true, client_name: 'Matheus Rocha', client_total_visits: 18, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Navalhado', service_id: sId, service_price_cents: 4500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 270), status: 'agendado' },
      { id: -106, _demo: true, client_name: 'Thiago Alves', client_total_visits: 42, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Barba Terapia + Corte', service_id: sId, service_price_cents: 7000, duration_min: 30, scheduled_at: sameDayTime(nowMin - 230), status: 'agendado' },
      { id: -108, _demo: true, client_name: 'Felipe Cardoso', client_total_visits: 25, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Social Tesoura', service_id: sId, service_price_cents: 4500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 190), status: 'agendado' },
      { id: -109, _demo: true, client_name: 'André Nogueira', client_total_visits: 15, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Barba Completa', service_id: sId, service_price_cents: 3500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 150), status: 'agendado' },
      { id: -110, _demo: true, client_name: 'Vinícius Lima', client_total_visits: 52, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Degradê + Sobrancelha', service_id: sId, service_price_cents: 5500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 110), status: 'agendado' },
      { id: -111, _demo: true, client_name: 'Rodrigo Teixeira', client_total_visits: 88, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Combo Executivo VIP', service_id: sId, service_price_cents: 9500, duration_min: 30, scheduled_at: sameDayTime(nowMin - 70), status: 'agendado' },
      // 8 Atendimentos de Hoje (1 Em Atendimento + 1 Próximo + 6 Em Espera — todos dentro de HOJE!)
      { id: -102, _demo: true, client_name: 'Rafael Mendes', client_total_visits: 105, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Combo VIP Navalhado', service_id: sId, service_price_cents: 9000, duration_min: 30, scheduled_at: sameDayTime(nowMin - 8), status: 'agendado' },
      { id: -103, _demo: true, client_name: 'Bruno Oliveira', client_total_visits: 14, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Social', service_id: sId, service_price_cents: 4000, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24), status: 'agendado' },
      { id: -104, _demo: true, client_name: 'Diego Costa', client_total_visits: 68, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Barba Completa + Sobrancelha', service_id: sId, service_price_cents: 5500, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF), status: 'agendado' },
      { id: -107, _demo: true, client_name: 'Gabriel Martins', client_total_visits: 9, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Clássico Tesoura', service_id: sId, service_price_cents: 4500, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF * 2), status: 'agendado' },
      { id: -112, _demo: true, client_name: 'Henrique Souza', client_total_visits: 22, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Degradê Navalhado', service_id: sId, service_price_cents: 5000, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF * 3), status: 'agendado' },
      { id: -113, _demo: true, client_name: 'Caio Batista', client_total_visits: 6, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte + Pigmentação', service_id: sId, service_price_cents: 6500, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF * 4), status: 'agendado' },
      { id: -114, _demo: true, client_name: 'Eduardo Pires', client_total_visits: 38, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte + Barba Vapor', service_id: sId, service_price_cents: 7500, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF * 5), status: 'agendado' },
      { id: -115, _demo: true, client_name: 'Leonardo Gomes', client_total_visits: 12, barber_name: 'Isaías Mariano', barber_id: bId, service_name: 'Corte Máquina + Pezinho', service_id: sId, service_price_cents: 3500, duration_min: 20, scheduled_at: sameDayTime(nowMin + 24 + stepF * 6), status: 'agendado' }
    ];
  }
  function openFinishDayServiceModalV32(ap) {
    if (!$('detailModalTitle') || !$('detailModalBody')) return;
    $('btnPrintDetail')?.classList.add('hidden');
    let extraItems = [];
    let finDiscountOn = false;
    let finDiscountType = 'percent';
    let finDiscountRaw = '';
    const baseCents = Number(ap.price_cents || ap.service_price_cents || 4500);
    function computeFinishTotals() {
      const subtotal = baseCents + extraItems.reduce((s, x) => s + x.price_cents, 0);
      let disc = 0;
      if (finDiscountOn) {
        const num = Number(String(finDiscountRaw || '0').replace(',', '.')) || 0;
        if (finDiscountType === 'percent') disc = Math.round(subtotal * Math.max(0, Math.min(100, num)) / 100);
        else disc = Math.min(subtotal, Math.max(0, Math.round(num * 100)));
      }
      return { subtotal, disc, totalCents: Math.max(0, subtotal - disc) };
    }
    function renderFinishBody() {
      const { subtotal, disc, totalCents } = computeFinishTotals();
      const svcOpts = (state.services || []).map((s) => `<option value="svc:${s.id}:${s.price_cents}:${esc(s.name)}">Serviço: ${esc(s.name)} (${fmtMoney(s.price_cents)})</option>`).join('');
      const prodOpts = (state.stock || []).map((p) => `<option value="prod:${p.id}:${p.sale_cents}:${esc(p.name)}">Produto: ${esc(p.name)} (${fmtMoney(p.sale_cents)})</option>`).join('');
      $('detailModalTitle').textContent = `✅ Finalizar Atendimento — ${ap.client_name}`;
      $('detailModalBody').innerHTML = `
        <div style="font-size:0.86rem;line-height:1.5;margin-bottom:10px;">
          <div><strong>Cliente:</strong> ${esc(ap.client_name)} · <strong>Barbeiro:</strong> ${esc(ap.barber_name || 'Barbeiro')}</div>
          <div><strong>Serviço previsto:</strong> ${esc(ap.service_name || 'Atendimento')} (${fmtMoney(baseCents)})</div>
          ${extraItems.length ? `<div style="margin-top:6px;"><strong>Extras adicionados:</strong> ${extraItems.map((x, idx) => `<span class="badge">${esc(x.name)} (${fmtMoney(x.price_cents)}) <button type="button" data-rm-extra="${idx}" style="background:none;border:0;color:#fca5a5;cursor:pointer;">✕</button></span>`).join(' ')}</div>` : ''}
          ${disc > 0 ? `<div style="color:#6ee7b7;font-size:0.8rem;margin-top:4px;">Subtotal: ${fmtMoney(subtotal)} · Desconto: -${fmtMoney(disc)}</div>` : ''}
          <div style="font-size:1.18rem;font-weight:900;color:#fde047;margin-top:6px;">Total a Receber: ${fmtMoney(totalCents)}</div>
        </div>
        <div style="padding:10px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);margin-bottom:10px;">
          <div style="font-size:0.8rem;font-weight:700;margin-bottom:6px;">Adicionar mais serviços ou produtos?</div>
          <div style="display:flex;gap:6px;">
            <select id="finExtraSelect" style="flex:1;"><option value="">Selecione um serviço ou produto extra...</option>${svcOpts}${prodOpts}</select>
            <button id="btnAddFinExtra" type="button" class="btn btn-sm btn-primary">+ Adicionar</button>
          </div>
        </div>
        <div style="padding:9px 10px;border-radius:10px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.09);margin-bottom:10px;">
          <label class="split-check-label" style="display:inline-flex;align-items:center;gap:8px;font-size:0.82rem;cursor:pointer;">
            <input id="finDiscountToggle" type="checkbox" ${finDiscountOn ? 'checked' : ''}>
            <span class="split-dot"></span>
            <span><strong>Aplicar desconto?</strong> (opcional)</span>
          </label>
          ${finDiscountOn ? `
            <div class="form-row" style="margin-top:8px;margin-bottom:0;">
              <label class="field">Tipo
                <select id="finDiscountTypeSel">
                  <option value="percent" ${finDiscountType === 'percent' ? 'selected' : ''}>Porcentagem (%)</option>
                  <option value="fixed" ${finDiscountType === 'fixed' ? 'selected' : ''}>Valor fixo (R$)</option>
                </select>
              </label>
              <label class="field">${finDiscountType === 'percent' ? 'Desconto (%)' : 'Desconto (R$)'}
                <input id="finDiscountValInp" type="text" inputmode="decimal" placeholder="${finDiscountType === 'percent' ? 'Ex: 10' : 'Ex: 5,00'}" value="${esc(finDiscountRaw)}">
              </label>
            </div>
          ` : ''}
        </div>
        <label class="field" style="margin-bottom:12px;">Forma de Pagamento / Recebimento
          <select id="finPayMethod">
            <option value="pix">Pix (Pago Agora)</option>
            <option value="cartao_credito">Cartão de Crédito (Pago Agora)</option>
            <option value="cartao_debito">Cartão de Débito (Pago Agora)</option>
            <option value="dinheiro">Dinheiro (Pago Agora)</option>
            <option value="fiado">Fiado / Pendente (Saldo Devedor)</option>
          </select>
        </label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="btnConfirmFinishSvc" type="button" class="btn btn-primary" style="flex:1;">✓ Concluir Serviço e Receber</button>
          <button type="button" class="btn" data-close="modalDetail">Voltar / Editar</button>
        </div>`;
      $('finDiscountToggle')?.addEventListener('change', (ev) => { finDiscountOn = ev.target.checked; renderFinishBody(); });
      $('finDiscountTypeSel')?.addEventListener('change', (ev) => { finDiscountType = ev.target.value; renderFinishBody(); });
      $('finDiscountValInp')?.addEventListener('input', (ev) => { finDiscountRaw = ev.target.value; });
      $('finDiscountValInp')?.addEventListener('blur', renderFinishBody);
      $('btnAddFinExtra')?.addEventListener('click', () => {
        const val = $('finExtraSelect')?.value || '';
        if (!val) return;
        const [kind, id, cents, ...rest] = val.split(':');
        extraItems.push({ kind, id: Number(id), price_cents: Number(cents || 0), name: rest.join(':') });
        renderFinishBody();
      });
      $('detailModalBody').querySelectorAll('[data-rm-extra]').forEach((b) => {
        b.addEventListener('click', () => { extraItems.splice(Number(b.dataset.rmExtra), 1); renderFinishBody(); });
      });
      $('btnConfirmFinishSvc')?.addEventListener('click', async () => {
        const { disc: finalDisc, totalCents: finalTotal } = computeFinishTotals();
        const payVal = $('finPayMethod')?.value || 'pix';
        const isFiado = payVal === 'fiado';
        const confirmed = await showUbMiniDialog({
          title: `Confirmar — ${ap.client_name}`,
          message: `Deseja concluir o atendimento de ${ap.client_name} no valor de ${fmtMoney(finalTotal)}${finalDisc > 0 ? ` (desconto ${fmtMoney(finalDisc)})` : ''} (${isFiado ? 'Fiado / Pendente' : payVal.toUpperCase()})?`,
          confirmText: '✓ Confirmar',
          cancelText: 'Voltar e Editar'
        });
        if (!confirmed) return;
        try {
          if (!ap._demo && ap.id > 0) {
            const items = [{ item_type: 'service', ref_id: ap.service_id || 0, name: ap.service_name || 'Serviço', qty: 1, unit_cents: Math.max(0, baseCents - finalDisc) }];
            extraItems.forEach((x) => items.push({ item_type: x.kind === 'prod' ? 'product' : 'service', ref_id: x.id || 0, name: x.name, qty: 1, unit_cents: x.price_cents }));
            await api('/api/sales', {
              method: 'POST',
              body: JSON.stringify({
                barber_id: ap.barber_id,
                client_id: ap.client_id || null,
                client_label: ap.client_name,
                payment_method: isFiado ? 'pix' : payVal,
                payment_status: isFiado ? 'pendente' : 'pago',
                notes: finalDisc > 0 ? `Desconto aplicado: ${fmtMoney(finalDisc)}` : '',
                items
              })
            });
            const doneRes = await api(`/api/appointments/${ap.id}/mark-done`, { method: 'POST', body: '{}' });
            await refreshAll();
            closeModal('modalDetail');
            showToast(doneRes?.advanced_early
              ? `✅ Atendimento de ${ap.client_name} adiantado e concluído! O horário original (${String(ap.scheduled_at || '').slice(11, 16)}) foi liberado imediatamente.`
              : `✅ Serviço de ${ap.client_name} concluído e registrado!`);
            renderDayServicesV32();
            return;
          } else {
            ap.status = 'concluido';
          }
          closeModal('modalDetail');
          showToast(`✅ Serviço de ${ap.client_name} concluído e registrado!`);
          renderDayServicesV32();
        } catch (err) { showToast(err.message || 'Erro ao concluir serviço.', true); }
      });
    }
    renderFinishBody();
    openModal('modalDetail');
  }

  function openCancelDayServiceModalV32(ap) {
    if (!$('detailModalTitle') || !$('detailModalBody')) return;
    $('detailModalTitle').textContent = `❌ Cancelar Atendimento — ${ap.client_name}`;
    $('detailModalBody').innerHTML = `
      <p class="muted" style="margin-top:0;">Escolha ou digite o motivo do cancelamento. O registro ficará salvo na aba <strong>Cancelados</strong> para controle da barbearia.</p>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
        <button type="button" class="btn btn-sm" data-quick-reason="Cliente faltou / Não compareceu">Cliente faltou</button>
        <button type="button" class="btn btn-sm" data-quick-reason="Cancelamento avulso">Cancelamento avulso</button>
        <button type="button" class="btn btn-sm" data-quick-reason="Motivo de força maior">Força maior</button>
        <button type="button" class="btn btn-sm" data-quick-reason="Sem justificativa">Sem justificativa</button>
      </div>
      <label class="field" style="margin-bottom:12px;">Motivo do Cancelamento
        <input id="cancelReasonInput" type="text" maxlength="180" placeholder="Digite o motivo ou clique numa opção acima..." required>
      </label>
      <div style="display:flex;gap:8px;">
        <button id="btnConfirmCancelSvc" type="button" class="btn btn-danger" style="flex:1;">Confirmar Cancelamento</button>
        <button type="button" class="btn" data-close="modalDetail">Voltar</button>
      </div>`;
    $('detailModalBody').querySelectorAll('[data-quick-reason]').forEach((b) => {
      b.addEventListener('click', () => { if ($('cancelReasonInput')) $('cancelReasonInput').value = b.dataset.quickReason; });
    });
    $('btnConfirmCancelSvc')?.addEventListener('click', async () => {
      const reason = ($('cancelReasonInput')?.value || '').trim() || 'Cancelamento sem justificativa';
      try {
        if (!ap._demo && ap.id > 0) {
          await api(`/api/appointments/${ap.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
          await refreshAll();
        } else {
          ap.status = 'cancelado';
          ap.cancel_reason = reason;
        }
        closeModal('modalDetail');
        showToast(`Cancelamento registrado (${reason}).`);
        renderDayServicesV32();
      } catch (err) { showToast(err.message || 'Erro ao cancelar.', true); }
    });
    openModal('modalDetail');
  }

  let _demoQueueCache = null;
  let _daySlideIdx = 0;
  let _overSlideIdx = 0;
  function getCarouselPageSizeV3215() {
    if (window.innerWidth <= 640) return 1;
    if (window.innerWidth <= 980) return 2;
    return 3;
  }
  function openExclusiveServiceModal() {
    if (!$('detailModalTitle') || !$('detailModalBody')) return;
    const allAppts = state.allAppointments || state.appointments || [];
    const activeExclusive = allAppts.find((a) => Number(a.is_exclusive) === 1 && String(a.status || '').toLowerCase() === 'em_execucao');
    if (activeExclusive) {
      showToast(`Já existe um atendimento exclusivo em execução (${activeExclusive.client_name || activeExclusive.client_label}). Finalize-o antes de iniciar outro.`, true);
      return;
    }
    const barberOpts = (state.barbers || []).filter((b) => b.active !== 0).map((b) => `<option value="${b.id}">[${esc(b.barber_code)}] ${esc(b.name)}</option>`).join('');
    const svcOpts = (state.services || []).filter((s) => s.active !== 0).map((s) => `<option value="${s.id}">#${s.code_num} ${esc(s.name)} — ${fmtMoney(s.price_cents)} (${s.duration_min}m)</option>`).join('');
    const cliOpts = '<option value="">— Cliente Avulso (na hora) —</option>' +
      (state.clients || []).map((c) => `<option value="${c.id}">${esc(c.name)}${c.phone ? ` (${esc(c.phone)})` : ''}</option>`).join('');

    $('detailModalTitle').textContent = '⚡ Atendimento Exclusivo (Imediato)';
    $('detailModalBody').innerHTML = `
      <p class="muted" style="margin-top:0;font-size:0.82rem;">
        Abre um atendimento <strong>direto em execução agora</strong>, sem exigir tempo mínimo de antecedência.
        <br><strong>Regra de exclusividade:</strong> apenas <strong>1 atendimento exclusivo</strong> pode estar em execução por vez.
      </p>
      <div class="form-row">
        <label class="field">Barbeiro *
          <select id="exBarber" required>${barberOpts}</select>
        </label>
        <label class="field">Serviço *
          <select id="exService" required>${svcOpts}</select>
        </label>
      </div>
      <div class="form-row">
        <label class="field">Cliente Cadastrado (opcional)
          <select id="exClient">${cliOpts}</select>
        </label>
        <label class="field">Ou Nome do Cliente Avulso *
          <input id="exClientLabel" type="text" placeholder="Ex: Cliente Balcão / João">
        </label>
      </div>
      <div class="form-row">
        <label class="field">WhatsApp (opcional)
          <input id="exClientPhone" type="tel" placeholder="(00) 90000-0000" maxlength="15">
        </label>
        <label class="field">Observação (opcional)
          <input id="exNotes" type="text" placeholder="Ex: Corte imediato / encaixe exclusivo">
        </label>
      </div>
      <div style="display:flex;gap:8px;margin-top:10px;">
        <button id="btnStartExclusiveNow" type="button" class="btn btn-primary" style="flex:1;">⚡ Iniciar em Execução Agora</button>
        <button type="button" class="btn" data-close="modalDetail">Cancelar</button>
      </div>`;

    $('exClient')?.addEventListener('change', () => {
      const selId = $('exClient').value;
      const lbl = $('exClientLabel');
      const ph = $('exClientPhone');
      if (selId) {
        const c = (state.clients || []).find((x) => String(x.id) === String(selId));
        if (lbl) { lbl.value = c ? c.name : ''; lbl.disabled = true; }
        if (ph) { ph.value = c ? formatBrPhone(c.phone || '') : ''; ph.disabled = true; }
      } else {
        if (lbl) { lbl.value = ''; lbl.disabled = false; }
        if (ph) { ph.value = ''; ph.disabled = false; }
      }
    });
    $('exClientPhone')?.addEventListener('input', (ev) => { ev.target.value = formatBrPhone(ev.target.value); });

    $('btnStartExclusiveNow')?.addEventListener('click', async () => {
      const barberId = Number($('exBarber')?.value || 0);
      const serviceId = Number($('exService')?.value || 0);
      const clientId = Number($('exClient')?.value || 0) || undefined;
      const clientLabel = ($('exClientLabel')?.value || '').trim() || 'Cliente Exclusivo';
      const clientPhone = ($('exClientPhone')?.value || '').trim();
      const notes = ($('exNotes')?.value || '').trim();
      if (!barberId || !serviceId) return showToast('Selecione o barbeiro e o serviço.', true);
      try {
        await api('/api/appointments', {
          method: 'POST',
          body: JSON.stringify({
            barber_id: barberId,
            service_id: serviceId,
            client_id: clientId,
            client_label: clientLabel,
            client_phone: clientPhone,
            notes: notes ? `[Exclusivo] ${notes}` : 'Atendimento Exclusivo Imediato',
            is_exclusive: true,
            immediate: true
          })
        });
        closeModal('modalDetail');
        const nowD = new Date(); const pad2 = (n) => String(n).padStart(2, '0');
        _daySvcDateStr = `${nowD.getFullYear()}-${pad2(nowD.getMonth() + 1)}-${pad2(nowD.getDate())}`;
        _daySvcTab = 'active';
        if ($('daySvcDate')) $('daySvcDate').value = _daySvcDateStr;
        document.querySelectorAll('[data-day-tab]').forEach((x) => x.classList.toggle('btn-primary', x.dataset.dayTab === 'active'));
        await refreshAll();
        showToast('⚡ Atendimento exclusivo iniciado em execução!');
      } catch (err) {
        showToast(err.message || 'Erro ao abrir atendimento exclusivo.', true);
      }
    });
    openModal('modalDetail');
  }

  function renderDayServicesV32() {
    const grid = $('dayServicesGrid');
    if (!grid) return;
    if ($('daySvcDate') && !$('daySvcDate').value) $('daySvcDate').value = _daySvcDateStr;
    const q = ($('daySvcSearch')?.value || '').trim().toLowerCase();
    const allAppts = state.allAppointments || state.appointments || [];
    const realOpenAll = allAppts.filter((a) => {
      const st = String(a.status || 'agendado').toLowerCase();
      return st !== 'concluido' && st !== 'cancelado';
    });
    const realDay = allAppts.filter((a) => {
      const isActiveExclusive = Number(a.is_exclusive) === 1 && String(a.status || '').toLowerCase() === 'em_execucao';
      return isActiveExclusive || String(a.scheduled_at || '').startsWith(_daySvcDateStr);
    });
    const realDayActive = realDay.filter((a) => { const st = String(a.status || 'agendado').toLowerCase(); return st !== 'concluido' && st !== 'cancelado'; });
    if (v21OwnerDesktopBypass && !realOpenAll.length && !_demoQueueCache) _demoQueueCache = getDemoDayQueueV32();
    const demoDay = (_demoQueueCache || []).filter((a) => String(a.scheduled_at || '').startsWith(_daySvcDateStr));
    const source = (_daySvcTab === 'active' && !realDayActive.length && v21OwnerDesktopBypass && !realOpenAll.length)
      ? demoDay
      : (realDay.length ? realDay : (v21OwnerDesktopBypass && !realOpenAll.length ? demoDay : []));

    // Update Exclusive button state inside Novo Serviço / Atendimento (1 active exclusive at a time)
    const activeExcl = allAppts.find((a) => Number(a.is_exclusive) === 1 && String(a.status || '').toLowerCase() === 'em_execucao');
    const btnComExcl = $('btnComandaStartExclusive');
    if (btnComExcl) {
      btnComExcl.textContent = activeExcl
        ? `⚡ Exclusivo em Execução (${activeExcl.client_name || activeExcl.client_label}) — Finalize para abrir outro`
        : '⚡ Iniciar Atendimento Exclusivo Agora';
      btnComExcl.disabled = Boolean(activeExcl);
    }

    _daySvcTab = 'active';
    let filtered = source.filter((a) => {
      const st = String(a.status || 'agendado').toLowerCase();
      return st !== 'concluido' && st !== 'cancelado';
    });
    if (q) filtered = filtered.filter((a) => `${a.client_name} ${a.barber_name} ${a.service_name} ${a.cancel_reason || ''}`.toLowerCase().includes(q));
    // Exclusive active appointment ALWAYS comes 1st; remaining follow strict chronological order!
    filtered.sort((a, b) => {
      const aEx = (Number(a.is_exclusive) === 1 && String(a.status || '').toLowerCase() === 'em_execucao') ? 0 : 1;
      const bEx = (Number(b.is_exclusive) === 1 && String(b.status || '').toLowerCase() === 'em_execucao') ? 0 : 1;
      if (aEx !== bEx) return aEx - bEx;
      return String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')) || (Number(a.id) - Number(b.id));
    });

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const nowMin = now.getHours() * 60 + now.getMinutes();

    function classifyTimeSlot(a) {
      const dt = String(a.scheduled_at || todayStr).slice(0, 10);
      const dateBr = dt.length === 10 ? `${dt.slice(8, 10)}/${dt.slice(5, 7)}` : '';
      const hm = String(a.scheduled_at || '').slice(11, 16) || '00:00';
      const [hh, mm] = hm.split(':').map((x) => parseInt(x, 10) || 0);
      const startMin = hh * 60 + mm;
      const dur = Number(a.duration_min || 40);
      const endMin = startMin + dur;
      const endHm = `${pad2(Math.floor(endMin / 60) % 24)}:${pad2(endMin % 60)}`;
      if (String(a.status || '').toLowerCase() === 'em_execucao') return { phase: 'live', dateBr, hm, endHm, startMin, endMin };
      if (dt < todayStr) return { phase: 'overdue', dateBr, hm, endHm, startMin, endMin };
      if (dt > todayStr) return { phase: 'future', dateBr, hm, endHm, startMin, endMin };
      if (nowMin > endMin) return { phase: 'overdue', dateBr, hm, endHm, startMin, endMin };
      if (nowMin >= startMin && nowMin <= endMin) return { phase: 'live', dateBr, hm, endHm, startMin, endMin };
      return { phase: 'future', dateBr, hm, endHm, startMin, endMin };
    }

    const enriched = filtered.map((a) => ({ a, slot: classifyTimeSlot(a) }));
    const mainList = _daySvcTab === 'active' ? enriched.filter((x) => x.slot.phase !== 'overdue') : enriched;
    let nextFutureMarked = false;

    const buildCardHtml = ({ a, slot }, idx, listPrefix) => {
      const st = String(a.status || 'agendado').toLowerCase();
      let cardCls = '', pill = '';
      if (st === 'cancelado') {
        cardCls = 'is-canceled';
        pill = '<span class="nx-status-pill canceled">● Cancelado</span>';
      } else if (st === 'concluido') {
        cardCls = 'is-done';
        pill = '<span class="nx-status-pill done">● Finalizado</span>';
      } else if (slot.phase === 'overdue') {
        cardCls = idx === 0 && listPrefix === 'over' ? 'is-overdue is-overdue-first' : 'is-overdue';
        pill = idx === 0 && listPrefix === 'over' ? '<span class="nx-status-pill overdue">⚡ Finalizar 1º</span>' : '<span class="nx-status-pill overdue">⏰ Encerrar</span>';
      } else if (slot.phase === 'live') {
        cardCls = 'is-live';
        pill = Number(a.is_exclusive) === 1
          ? '<span class="nx-status-pill exclusive">⚡ Em Execução (Exclusivo)</span>'
          : '<span class="nx-status-pill live">⚡ Em Execução</span>';
      } else if (!nextFutureMarked) {
        nextFutureMarked = true;
        pill = '<span class="nx-status-pill next">● Próximo</span>';
      } else {
        pill = '<span class="nx-status-pill queued">● Em Espera</span>';
      }
      const ins = getClientInsignia(a.client_total_visits || 0);
      const isExclActive = Number(a.is_exclusive) === 1 && st === 'em_execucao';
      let exclCountdownHtml = '';
      if (isExclActive) {
        const expMs = a.exclusive_expires_at ? Date.parse(a.exclusive_expires_at) : (Date.parse(a.created_at || '') + 3 * 86400000);
        const remMs = Number.isFinite(expMs) ? Math.max(0, expMs - Date.now()) : (3 * 86400000);
        const remD = Math.floor(remMs / 86400000);
        const remH = Math.floor((remMs % 86400000) / 3600000);
        const remM = Math.floor((remMs % 3600000) / 60000);
        exclCountdownHtml = `<div style="font-size:0.72rem;color:#fde68a;margin-top:3px;">⏳ Válido por <strong>${remD}d ${remH}h ${remM}m</strong> (expira em 3 dias sem entrar em caixa)</div>`;
      }
      const timeLabelHtml = isExclActive ? '★ Sem horário fixo (1º Lugar)' : `📅 ${esc(slot.dateBr)} · ${esc(slot.hm)}–${esc(slot.endHm)}`;
      return `<div class="nx-svc-card ${cardCls}">
        <div class="nx-svc-top">${pill}<span class="nx-svc-time">${timeLabelHtml}</span></div>
        <div class="nx-svc-client">${esc(a.client_name || 'Cliente')} <span class="client-insignia ${ins.cls}">${ins.label}</span></div>
        <div class="nx-svc-meta">
          <div>✂ <strong>${esc(a.service_name || 'Serviço a definir')}</strong> · ${esc(a.barber_name || 'Barbeiro')}</div>
          ${exclCountdownHtml}
          ${st === 'cancelado' && a.cancel_reason ? `<div style="color:#fca5a5;margin-top:3px;">Motivo: <strong>${esc(a.cancel_reason)}</strong></div>` : ''}
        </div>
        ${listPrefix === 'over' || _daySvcTab === 'active' ? `<div class="nx-svc-actions">
          <button type="button" class="btn btn-sm btn-primary" data-act-finish="${listPrefix}:${idx}" style="flex:1;">✅ Finalizar Serviço</button>
          <button type="button" class="btn btn-sm btn-danger" data-act-cancel="${listPrefix}:${idx}">❌ Cancelar</button>
        </div>` : (_daySvcTab === 'done' ? `<div class="nx-svc-actions">
          <button type="button" class="btn btn-sm" data-act-print="${listPrefix}:${idx}" style="flex:1;">🖨 Imprimir Comprovante</button>
        </div>` : '')}
      </div>`;
    };

    // Highlight "Hoje" button in green when viewing today with active/upcoming appointments
    const btnToday = $('btnDayToday');
    if (btnToday) {
      const isViewingToday = _daySvcDateStr === todayStr;
      btnToday.classList.toggle('is-today-live', isViewingToday && mainList.length > 0 && _daySvcTab === 'active');
    }

    const pageSize = getCarouselPageSizeV3215();
    const maxDaySlide = Math.max(0, mainList.length - pageSize);
    if (_daySlideIdx > maxDaySlide) _daySlideIdx = maxDaySlide;
    if (_daySlideIdx < 0) _daySlideIdx = 0;

    // 1) Top grid: EXACT whole cards visible (ZERO cut-off cards!), steps 1 full card per click!
    const visibleMain = mainList.slice(_daySlideIdx, _daySlideIdx + pageSize);
    grid.innerHTML = visibleMain.length
      ? visibleMain.map((item, localIdx) => buildCardHtml(item, _daySlideIdx + localIdx, 'main')).join('')
      : `<div class="muted" style="font-size:0.84rem;grid-column:1/-1;">Nenhum atendimento em <strong>${_daySvcTab === 'active' ? 'Em Execução' : (_daySvcTab === 'done' ? 'Finalizados' : 'Cancelados')}</strong> para ${_daySvcDateStr}.</div>`;
    if ($('btnDayScrollLeft')) $('btnDayScrollLeft').disabled = _daySlideIdx <= 0;
    if ($('btnDayScrollRight')) $('btnDayScrollRight').disabled = _daySlideIdx >= maxDaySlide;

    // 2) Separate bottom section: ALWAYS visible & ALWAYS independent of date navigation (ZERO cut-off cards!)
    const allOpenSource = realOpenAll.length ? realOpenAll : (v21OwnerDesktopBypass ? (_demoQueueCache || []) : []);
    const effectiveOverdue = allOpenSource
      .filter((a) => {
        const st = String(a.status || 'agendado').toLowerCase();
        return st !== 'concluido' && st !== 'cancelado';
      })
      .map((a) => ({ a, slot: classifyTimeSlot(a) }))
      .filter((x) => x.slot.phase === 'overdue')
      .sort((x, y) => String(x.a.scheduled_at || '').localeCompare(String(y.a.scheduled_at || '')));

    const maxOverSlide = Math.max(0, effectiveOverdue.length - pageSize);
    if (_overSlideIdx > maxOverSlide) _overSlideIdx = maxOverSlide;
    if (_overSlideIdx < 0) _overSlideIdx = 0;

    const overCard = $('overdueServicesCard');
    const overGrid = $('overdueServicesGrid');
    const overBadge = $('overdueCountBadge');
    if (overCard && overGrid) {
      overCard.classList.remove('hidden');
      if (overBadge) overBadge.textContent = String(effectiveOverdue.length);
      const visibleOver = effectiveOverdue.slice(_overSlideIdx, _overSlideIdx + pageSize);
      overGrid.innerHTML = visibleOver.length
        ? visibleOver.map((item, localIdx) => buildCardHtml(item, _overSlideIdx + localIdx, 'over')).join('')
        : '<div class="muted" style="font-size:0.82rem;grid-column:1/-1;">✅ Nenhum atendimento concluído aguardando finalização no momento (0/5).</div>';
    }
    if ($('btnOverScrollLeft')) $('btnOverScrollLeft').disabled = _overSlideIdx <= 0;
    if ($('btnOverScrollRight')) $('btnOverScrollRight').disabled = _overSlideIdx >= maxOverSlide;

    const bindCardButtons = (container) => {
      if (!container) return;
      container.querySelectorAll('[data-act-finish]').forEach((b) => {
        b.addEventListener('click', async () => {
          const [which, rawIdx] = String(b.dataset.actFinish).split(':');
          const idx = Number(rawIdx);
          const item = which === 'over' ? effectiveOverdue[idx] : mainList[idx];
          if (!item) return;
          // Strict queue rule: if ANY overdue exists, ONLY the 1st (oldest) overdue (or an active exclusive service) can be finalized!
          const isExclusiveActive = Number(item.a?.is_exclusive) === 1 && String(item.a?.status || '').toLowerCase() === 'em_execucao';
          if (effectiveOverdue.length > 0 && !isExclusiveActive && !(which === 'over' && idx === 0)) {
            await showUbMiniDialog({
              title: 'Ordem Correta da Fila',
              message: 'Finalize ou cancele os serviços anteriores já concluídos na ordem correta (do mais antigo para o mais recente).',
              confirmText: 'OK',
              alertOnly: true
            });
            return;
          }
          openFinishDayServiceModalV32(item.a);
        });
      });
      container.querySelectorAll('[data-act-cancel]').forEach((b) => {
        b.addEventListener('click', () => {
          const [which, rawIdx] = String(b.dataset.actCancel).split(':');
          const item = which === 'over' ? effectiveOverdue[Number(rawIdx)] : mainList[Number(rawIdx)];
          if (item) openCancelDayServiceModalV32(item.a);
        });
      });
      container.querySelectorAll('[data-act-print]').forEach((b) => {
        b.addEventListener('click', () => {
          const [which, rawIdx] = String(b.dataset.actPrint).split(':');
          const item = which === 'over' ? effectiveOverdue[Number(rawIdx)] : mainList[Number(rawIdx)];
          if (item && typeof openPrintCompletedServiceModalV325 === 'function') {
            openPrintCompletedServiceModalV325(item.a, item.slot);
          }
        });
      });
    };
    bindCardButtons(grid);
    bindCardButtons(overGrid);
  }

  let _autoReturnTodayTimerV3214 = null;
  function scheduleAutoReturnTodayV3214() {
    if (_autoReturnTodayTimerV3214) { clearTimeout(_autoReturnTodayTimerV3214); _autoReturnTodayTimerV3214 = null; }
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    const todayStr = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    if (_daySvcDateStr !== todayStr) {
      _autoReturnTodayTimerV3214 = setTimeout(() => {
        const nowD = new Date();
        _daySvcDateStr = `${nowD.getFullYear()}-${p(nowD.getMonth() + 1)}-${p(nowD.getDate())}`;
        if ($('daySvcDate')) $('daySvcDate').value = _daySvcDateStr;
        renderDayServicesV32();
      }, 5 * 60 * 1000);
    }
  }

  function initDayServicesV32() {
    enforceGlobal4DigitDateBoundsV322();
    document.querySelectorAll('[data-day-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        _daySvcTab = b.dataset.dayTab;
        document.querySelectorAll('[data-day-tab]').forEach((x) => x.classList.toggle('btn-primary', x === b));
        renderDayServicesV32();
      });
    });
    const shiftDay = (delta) => {
      const d = new Date(`${_daySvcDateStr}T12:00:00`);
      d.setDate(d.getDate() + delta);
      const p = (n) => String(n).padStart(2, '0');
      _daySvcDateStr = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      if ($('daySvcDate')) $('daySvcDate').value = _daySvcDateStr;
      scheduleAutoReturnTodayV3214();
      renderDayServicesV32();
    };
    $('btnDayPrev')?.addEventListener('click', () => shiftDay(-1));
    $('btnDayNext')?.addEventListener('click', () => shiftDay(1));
    $('btnDayToday')?.addEventListener('click', () => {
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      _daySvcDateStr = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      if ($('daySvcDate')) $('daySvcDate').value = _daySvcDateStr;
      scheduleAutoReturnTodayV3214();
      renderDayServicesV32();
    });
    $('daySvcDate')?.addEventListener('change', (e) => { if (e.target.value) { _daySvcDateStr = e.target.value; scheduleAutoReturnTodayV3214(); renderDayServicesV32(); } });
    $('daySvcSearch')?.addEventListener('input', renderDayServicesV32);
    initComandaModeControls();
    initRealtimeAutoUpdaterV666();
    applyBlockDateBoundsV32();
    renderDayServicesV32();
  }

  let _ubCurrentBuildSig = null;
  let _ubUpdatingNow = false;
  function initRealtimeAutoUpdaterV666() {
    if (window._ubAutoUpdaterInit) return;
    window._ubAutoUpdaterInit = true;
    const subEl = $('shopSubtitle');

    async function checkLiveUpdate(manual = false) {
      if (_ubUpdatingNow) return;
      try {
        const res = await fetch(`/health?_t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const h = await res.json();
        const ver = String(h.version || '6.6.8');
        const sig = `${ver}:${h.assets_hash || ''}`;
        if (subEl) subEl.textContent = `v${ver} · Atualização automática`;
        if (!_ubCurrentBuildSig) {
          _ubCurrentBuildSig = sig;
          if (manual) showToast(`✓ Você já está na versão mais recente (v${ver})!`);
          return;
        }
        if (sig !== _ubCurrentBuildSig) {
          _ubUpdatingNow = true;
          showToast(manual ? `✨ Nova atualização v${ver} encontrada! Atualizando agora...` : `✨ Nova versão v${ver} pronta. Ela entra quando você fizer uma pausa.`);
          try {
            if ('caches' in window) {
              const ks = await caches.keys();
              await Promise.all(ks.map((k) => caches.delete(k)));
            }
            if ('serviceWorker' in navigator) {
              const regs = await navigator.serviceWorker.getRegistrations();
              await Promise.all(regs.map((r) => r.update().catch(() => {})));
            }
          } catch {}
          if (manual) setTimeout(() => window.location.reload(), 900);
          else ubReloadWhenIdle();
        } else if (manual) {
          showToast(`✓ UltraBarber v${ver} já está atualizado!`);
        }
      } catch {
        if (manual) showToast('Sem conexão para verificar atualização agora.');
      }
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!_ubUpdatingNow && ubHadServiceWorker) {
          _ubUpdatingNow = true;
          ubReloadWhenIdle();
        }
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkLiveUpdate(false);
    });
    window.addEventListener('focus', () => checkLiveUpdate(false));
    checkLiveUpdate(false);
    setInterval(() => { if (!document.hidden) checkLiveUpdate(false); }, 45000);
  }

  let _comandaSelectedSlot = '';
  function getTodayLocalIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function renderComandaScheduleSlots() {
    const dateInp = $('comandaSchedDate');
    const pillsEl = $('comandaDayPills');
    const slotsEl = $('comandaSlotsGrid');
    if (!dateInp || !slotsEl) return;
    const todayIso = getTodayLocalIso();
    const maxD = new Date();
    maxD.setFullYear(maxD.getFullYear() + 1);
    const p = (n) => String(n).padStart(2, '0');
    const maxIso = `${maxD.getFullYear()}-${p(maxD.getMonth() + 1)}-${p(maxD.getDate())}`;
    dateInp.min = todayIso;
    dateInp.max = maxIso;
    if (!dateInp.value || dateInp.value < todayIso) dateInp.value = todayIso;
    const selDate = dateInp.value;

    if (pillsEl) {
      const weekNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
      const pills = [];
      const base = new Date();
      for (let i = 0; i < 6; i++) {
        const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
        const iso = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
        const lbl = i === 0 ? 'Hoje' : (i === 1 ? 'Amanhã' : window.UBMundo.diaCurto(iso, `${weekNames[d.getDay()]} ${p(d.getDate())}/${p(d.getMonth() + 1)}`));
        pills.push(`<button type="button" class="btn btn-sm ${selDate === iso ? 'btn-primary' : ''}" data-comanda-day="${iso}">${lbl}</button>`);
      }
      pillsEl.innerHTML = pills.join('');
      pillsEl.querySelectorAll('[data-comanda-day]').forEach((b) => {
        b.addEventListener('click', () => {
          dateInp.value = b.dataset.comandaDay;
          _comandaSelectedSlot = '';
          if ($('comandaSchedTimeDisplay')) $('comandaSchedTimeDisplay').value = '';
          if ($('btnComandaConfirmSchedule')) $('btnComandaConfirmSchedule').disabled = true;
          renderComandaScheduleSlots();
        });
      });
    }

    const isClosed = closedDays.has(selDate);
    if (isClosed) {
      slotsEl.innerHTML = '<span class="muted">Agenda fechada manualmente para esta data.</span>';
      return;
    }
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const minAdvMin = Math.max(5, Number((state.settings && state.settings.min_advance_min) ?? 30));
    const isToday = selDate === todayIso;
    const chosenBarberId = Number($('saleBarberSelect')?.value || 0);
    const allAppts = state.allAppointments || state.appointments || [];
    const selServicesDur = (state.cart || []).filter((it) => it.item_type === 'service').reduce((acc, it) => {
      const sv = (state.services || []).find((s) => Number(s.id) === Number(it.ref_id));
      return acc + (Number(sv?.duration_min || 30) * Number(it.qty || 1));
    }, 0) || 30;
    const busyIntervals = allAppts
      .filter((a) => String(a.scheduled_at || '').startsWith(selDate) && a.status !== 'cancelado' && a.status !== 'concluido' && (!chosenBarberId || Number(a.barber_id) === chosenBarberId))
      .map((a) => {
        const [ah, am] = String(a.scheduled_at).slice(11, 16).split(':').map((x) => parseInt(x, 10) || 0);
        const sM = ah * 60 + am;
        return { start: sM, end: sM + Number(a.duration_min || 30) + 10 };
      });
    const slotsForDay = getDynamicWorkSlots();
    slotsEl.innerHTML = slotsForDay.map((hm) => {
      const [hh, mm] = hm.split(':').map((x) => parseInt(x, 10) || 0);
      const slotMin = hh * 60 + mm;
      const slotEnd = slotMin + selServicesDur + 10;
      const tooSoonOrPast = isToday && slotMin < (nowMin + minAdvMin);
      const busy = busyIntervals.some((iv) => slotMin < iv.end && iv.start < slotEnd);
      const disabled = busy || tooSoonOrPast;
      const fullIso = `${selDate}T${hm}`;
      const isSelected = _comandaSelectedSlot === fullIso && !disabled;
      return `<button type="button" class="slot-chip ${disabled ? 'is-busy' : ''} ${isSelected ? 'is-selected' : ''}" ${disabled ? 'disabled' : `data-comanda-slot="${fullIso}"`}>${hm}</button>`;
    }).join('');
    slotsEl.querySelectorAll('[data-comanda-slot]').forEach((b) => {
      b.addEventListener('click', () => {
        const picked = b.dataset.comandaSlot;
        if (_comandaSelectedSlot === picked) {
          _comandaSelectedSlot = '';
          if ($('comandaSchedTimeDisplay')) $('comandaSchedTimeDisplay').value = '';
          if ($('btnComandaConfirmSchedule')) $('btnComandaConfirmSchedule').disabled = true;
        } else {
          _comandaSelectedSlot = picked;
          if ($('comandaSchedTimeDisplay')) $('comandaSchedTimeDisplay').value = (window.UBMundo.dia(_comandaSelectedSlot.slice(0, 10)) + ' · ' + _comandaSelectedSlot.slice(11, 16));
          if ($('btnComandaConfirmSchedule')) $('btnComandaConfirmSchedule').disabled = false;
        }
        renderComandaScheduleSlots();
      });
    });
  }

  function resolveComandaSelection() {
    const barberId = Number($('saleBarberSelect')?.value || (state.barbers?.[0]?.id || 0));
    const clientId = Number($('saleClientSelect')?.value || 0) || undefined;
    const cliObj = clientId ? (state.clients || []).find((c) => Number(c.id) === clientId) : null;
    const rawLabel = ($('saleClientLabel')?.value || '').trim();
    const clientLabel = cliObj ? cliObj.name : (rawLabel || 'Não informado');
    const missingClient = false;
    const clientPhone = cliObj ? (cliObj.phone || '') : '';
    const firstSvcInCart = (state.cart || []).find((it) => it.item_type === 'service' && it.ref_id > 0);
    const serviceId = firstSvcInCart ? Number(firstSvcInCart.ref_id) : Number(state.services?.[0]?.id || 0);
    const notes = ($('saleNotes')?.value || '').trim();
    return { barberId, clientId, clientLabel, missingClient, clientPhone, serviceId, notes };
  }

  function initComandaModeControls() {
    const chk = $('chkComandaExclusive');
    const exBox = $('comandaExclusiveBox');
    const scBox = $('comandaScheduleBox');
    if (!chk) return;
    const syncMode = () => {
      const isExcl = Boolean(chk.checked);
      exBox?.classList.toggle('hidden', !isExcl);
      scBox?.classList.toggle('hidden', isExcl);
      if (!isExcl) renderComandaScheduleSlots();
    };
    chk.addEventListener('change', syncMode);
    $('comandaSchedDate')?.addEventListener('change', () => {
      const todayIso = getTodayLocalIso();
      if ($('comandaSchedDate').value < todayIso) {
        $('comandaSchedDate').value = todayIso;
        showToast('Datas retroativas não estão disponíveis para marcação.');
      }
      _comandaSelectedSlot = '';
      if ($('comandaSchedTimeDisplay')) $('comandaSchedTimeDisplay').value = '';
      if ($('btnComandaConfirmSchedule')) $('btnComandaConfirmSchedule').disabled = true;
      renderComandaScheduleSlots();
    });
    $('saleBarberSelect')?.addEventListener('change', () => {
      if (!chk.checked) renderComandaScheduleSlots();
    });

    $('btnComandaStartExclusive')?.addEventListener('click', async () => {
      const info = resolveComandaSelection();
      if (info.missingClient) {
        showToast('Inclua ao menos o nome do cliente (e o serviço, se desejar) para confirmar o atendimento.', true);
        if ($('saleClientLabel') && !$('saleClientLabel').disabled) $('saleClientLabel').focus();
        else $('saleClientSearch')?.focus();
        return;
      }
      try {
        await api('/api/appointments', {
          method: 'POST',
          body: JSON.stringify({
            barber_id: info.barberId || undefined,
            service_id: info.serviceId || undefined,
            allow_custom_service: !info.serviceId,
            client_id: info.clientId,
            client_label: info.clientLabel,
            client_phone: info.clientPhone,
            notes: info.notes ? `[Exclusivo] ${info.notes}` : (info.serviceId ? 'Atendimento Exclusivo Imediato' : 'Atendimento Exclusivo Avulso / Personalizado'),
            is_exclusive: true,
            immediate: true
          })
        });
        chk.checked = false;
        syncMode();
        _daySvcDateStr = getTodayLocalIso();
        if ($('daySvcDate')) $('daySvcDate').value = _daySvcDateStr;
        await refreshAll();
        showToast(`⚡ Atendimento exclusivo de ${info.clientLabel} incluído em 1º lugar!`);
      } catch (err) {
        showToast(err.message || 'Erro ao incluir atendimento exclusivo.', true);
      }
    });

    $('btnComandaConfirmSchedule')?.addEventListener('click', async () => {
      const info = resolveComandaSelection();
      if (info.missingClient) {
        showToast('Inclua ao menos o nome do cliente (e o serviço, se desejar) para confirmar a marcação.', true);
        if ($('saleClientLabel') && !$('saleClientLabel').disabled) $('saleClientLabel').focus();
        else $('saleClientSearch')?.focus();
        return;
      }
      if (!_comandaSelectedSlot) return showToast('Escolha o dia e o horário disponível abaixo primeiro.', true);
      try {
        await api('/api/appointments', {
          method: 'POST',
          body: JSON.stringify({
            barber_id: info.barberId || undefined,
            service_id: info.serviceId || undefined,
            allow_custom_service: !info.serviceId,
            client_id: info.clientId,
            client_label: info.clientLabel,
            client_phone: info.clientPhone,
            scheduled_at: _comandaSelectedSlot,
            notes: info.notes || (!info.serviceId ? 'Atendimento Avulso / Personalizado' : '')
          })
        });
        const bookedDate = _comandaSelectedSlot.slice(0, 10);
        const bookedHm = _comandaSelectedSlot.slice(11, 16);
        _comandaSelectedSlot = '';
        if ($('comandaSchedTimeDisplay')) $('comandaSchedTimeDisplay').value = '';
        if ($('btnComandaConfirmSchedule')) $('btnComandaConfirmSchedule').disabled = true;
        _daySvcDateStr = bookedDate;
        if ($('daySvcDate')) $('daySvcDate').value = bookedDate;
        await refreshAll();
        const avulsoNote = !info.serviceId ? ' Será reservado automaticamente 30 minutos para esse atendimento.' : '';
        showToast(`📅 Horário marcado para ${info.clientLabel} em ${window.UBMundo.dia(bookedDate)} às ${bookedHm}!${avulsoNote}`);
      } catch (err) {
        showToast(err.message || 'Erro ao confirmar marcação.', true);
      }
    });
    syncMode();
  }

  // V3.2.1: Sync Owner Security Alerts (e.g. Barber password changes via email recovery) into Topbar Notifications!
  async function loadOwnerSecurityAlertsV321() {
    try {
      const r = await api('/api/owner-alerts');
      const alerts = r.alerts || [];
      if (!alerts.length) return;
      const unread = alerts.filter((a) => !a.read_flag);
      const listEl = $('notifList');
      const countEl = $('notifCount');
      if (countEl) {
        const baseCount = parseInt(countEl.textContent || '0', 10) || 0;
        countEl.textContent = String(Math.max(baseCount, unread.length));
        if (unread.length > 0) countEl.classList.remove('hidden');
      }
      if (listEl) {
        const secHtml = alerts.slice(0, 6).map((a) => `
          <div class="notif-item" style="border-left:3px solid #f59e0b;padding-left:8px;">
            <strong>${esc(a.title)}</strong>
            <div class="muted" style="font-size:0.74rem;">${esc(a.details)}</div>
            <div style="margin-top:4px;display:flex;gap:6px;">
              <button type="button" class="btn btn-sm btn-primary" data-go-barbers-sec="1">Verificar / Bloquear Barbeiro</button>
            </div>
          </div>`).join('');
        listEl.insertAdjacentHTML('afterbegin', secHtml);
        listEl.querySelectorAll('[data-go-barbers-sec]').forEach((b) => {
          b.addEventListener('click', () => {
            api('/api/owner-alerts/read-all', { method: 'POST', body: '{}' }).catch(() => {});
            $('notifPopover')?.classList.add('hidden');
            document.querySelector('.tab-btn[data-tab="cadastros"]')?.click();
          });
        });
      }
      if (unread.length > 0) {
        showToast(`🔐 Alerta de Segurança: ${unread[0].title}. Abra Notificações para revisar!`);
      }
    } catch {}
  }

  // V2.9 Home Plan Promo Banner -> jumps straight to Planos & Config
  $('btnHomeOpenPlans')?.addEventListener('click', () => {
    const btn = document.querySelector('.tab-btn[data-tab="config"]');
    if (btn) btn.click();
    setTimeout(() => $('plansGrid')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  });

  // V2.9 Stock Search Filter (filters existing products list & quick pick live!)
  $('stockSearchInput')?.addEventListener('input', () => {
    const q = ($('stockSearchInput')?.value || '').trim().toLowerCase();
    document.querySelectorAll('#stockList .list-item').forEach((row) => {
      row.style.display = !q || row.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
    const pick = $('stockQuickPick');
    if (pick) {
      Array.from(pick.options).forEach((opt, idx) => {
        if (idx === 0) return;
        opt.hidden = Boolean(q && !opt.textContent.toLowerCase().includes(q));
      });
    }
  });

  // V2.9 Partners, Subgerentes & Caixa/Recepção (permissões granulares e senha própria)
  const syncPartnerPermsVisibility = () => {
    const roleVal = $('partnerRole')?.value || 'socio_gerente';
    $('partnerPermsWrap')?.classList.toggle('hidden', roleVal === 'socio_gerente');
  };
  $('partnerRole')?.addEventListener('change', syncPartnerPermsVisibility);
  syncPartnerPermsVisibility();
  async function loadPartnersV29() {
    const box = $('partnersList');
    if (!box) return;
    try {
      const r = await api('/api/partners');
      const list = r.partners || [];
      if (!list.length) {
        box.innerHTML = '<div class="muted" style="font-size:0.82rem;">Nenhum sócio, subgerente ou operador de caixa cadastrado ainda.</div>';
        return;
      }
      const roleOrder = { socio_gerente: 1, socio: 2, subgerente_geral: 3, subgerente_local: 4, caixa: 5 };
      const sortedList = [...list].sort((a, b) => (roleOrder[a.role] || 9) - (roleOrder[b.role] || 9));
      window._partnersCacheV71 = sortedList;
      box.innerHTML = sortedList.map((p) => {
        const roleLabels = {
          socio_gerente: 'Sócio-Gerente · Acesso Total',
          socio: 'Sócio',
          subgerente_local: 'Subgerente Local',
          subgerente_geral: 'Subgerente Geral',
          caixa: 'Caixa / Recepção'
        };
        const badge = `<span class="badge ${p.role === 'socio_gerente' ? 'ok' : ''}">${roleLabels[p.role] || p.role}</span>`;
        const perms = p.role === 'socio_gerente'
          ? 'Acesso pleno (igual ao dono)'
          : [
              p.permissions?.caixa ? 'Ver Financeiro' : '',
              p.permissions?.caixa_entrada ? 'Entrada Caixa' : '',
              p.permissions?.caixa_saida ? `Saída Caixa (${p.permissions?.caixa_auth_mode === 'direta' ? 'Direta' : 'c/ Senha'})` : '',
              p.permissions?.estoque ? 'Estoque' : '',
              p.permissions?.cadastros ? 'Cadastros' : '',
              p.permissions?.config ? 'Config' : '',
              p.permissions?.audit_log_view ? 'Ver Registro Geral' : ''
            ].filter(Boolean).join(', ') || 'Apenas Comanda/Agenda';
        const codeTag = p.partner_code ? `<span class="badge" style="font-family:monospace;">${esc(p.partner_code)}</span>` : '';
        return `<div class="list-item">
          <div>
            <div class="item-title">${esc(p.name)} ${badge} ${codeTag}</div>
            <div class="item-meta">${esc(p.email)}${p.phone ? ` · ${esc(p.phone)}` : ''} · Permissões: ${esc(perms)}</div>
          </div>
          <div class="item-actions">
            <button type="button" class="btn btn-sm" data-edit-partner="${p.id}">✏️ Editar / Reenviar Código</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-partner="${p.id}">Revogar</button>
          </div>
        </div>`;
      }).join('');
      box.querySelectorAll('[data-edit-partner]').forEach((b) => {
        b.addEventListener('click', () => {
          const pid = Number(b.getAttribute('data-edit-partner'));
          const p = (window._partnersCacheV71 || []).find((x) => Number(x.id) === pid);
          if (!p) return;
          if ($('editPartnerId')) $('editPartnerId').value = p.id;
          if ($('editPartnerName')) $('editPartnerName').value = p.name || '';
          if ($('editPartnerPhone')) $('editPartnerPhone').value = p.phone || '';
          if ($('editPartnerRole')) $('editPartnerRole').value = p.role || 'socio';
          if ($('editPartnerShare')) $('editPartnerShare').value = Number(p.share_pct || 0);
          if ($('editPartnerAuditView')) $('editPartnerAuditView').checked = Boolean(p.permissions?.audit_log_view);
          if ($('editPartnerPermCaixa')) $('editPartnerPermCaixa').checked = Boolean(p.permissions?.caixa);
          if ($('editPartnerPermCaixaSaida')) $('editPartnerPermCaixaSaida').checked = Boolean(p.permissions?.caixa_saida);
          if ($('editPartnerPermEstoque')) $('editPartnerPermEstoque').checked = Boolean(p.permissions?.estoque);
          if ($('editPartnerPermCadastros')) $('editPartnerPermCadastros').checked = Boolean(p.permissions?.cadastros);
          if ($('editPartnerPermConfig')) $('editPartnerPermConfig').checked = Boolean(p.permissions?.config);
          if ($('editPartnerPermDelCli')) $('editPartnerPermDelCli').checked = Boolean(p.permissions?.clientes_delete);
          if ($('editPartnerPermCodeText')) $('editPartnerPermCodeText').textContent = `Código Permanente: ${p.partner_code || '—'}`;
          $('editPartnerModal')?.classList.remove('hidden');
        });
      });
      box.querySelectorAll('[data-del-partner]').forEach((b) => {
        b.addEventListener('click', async () => {
          await api(`/api/partners/${b.getAttribute('data-del-partner')}`, { method: 'DELETE' });
          showToast('✓ Acesso revogado imediatamente.');
          loadPartnersV29();
        });
      });
    } catch {}
  }
  $('partnerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/partners', {
        method: 'POST',
        body: JSON.stringify({
          name: $('partnerName')?.value.trim(),
          phone: $('partnerPhone')?.value.trim(),
          role: $('partnerRole')?.value || 'socio_gerente',
          share_pct: Number($('partnerSharePct')?.value || 0),
          email: $('partnerEmail')?.value.trim(),
          password: $('partnerPassword')?.value || '',
          permissions: {
            caixa: Boolean($('permCaixa')?.checked),
            caixa_entrada: Boolean($('permCaixaEntrada')?.checked),
            caixa_saida: Boolean($('permCaixaSaida')?.checked),
            caixa_auth_mode: $('permCaixaAuthMode')?.value === 'direta' ? 'direta' : 'senha',
            estoque: Boolean($('permEstoque')?.checked),
            cadastros: Boolean($('permCadastros')?.checked),
            config: Boolean($('permConfig')?.checked)
          }
        })
      });
      $('partnerForm')?.reset();
      syncPartnerPermsVisibility();
      const prefix = String(r.role || '').startsWith('subgerente') ? 'SUB' : (r.role === 'caixa' ? 'CXA' : 'SOC');
      const codeStr = r.id ? ` Código de login: ${prefix}-${String(r.id).padStart(4, '0')}` : '';
      showToast('✓ Acesso cadastrado com sucesso!' + codeStr);
      loadPartnersV29();
    } catch (err) {
      showToast(err.message || 'Erro ao cadastrar acesso.', true);
    }
  });

  // Put "Saldo a receber" on its own dedicated line underneath Comissão in #barbersList
  const barberCardObs = new MutationObserver(() => {
    document.querySelectorAll('#barbersList .item-meta').forEach((el) => {
      if (el.dataset.v28Split || !el.textContent.includes('Saldo')) return;
      el.dataset.v28Split = '1';
      el.innerHTML = el.innerHTML.replace(/·\s*(Saldo[^<]+)/i, '<span class="barber-balance-line">$1</span>');
    });
  });
  if ($('barbersList')) barberCardObs.observe($('barbersList'), { childList: true });

  // === UltraBarber v3.2.5: Branded Print Shell (Watermark + Corner Badge), Receivables (Fiado), Completed Service Print & Smart Multi-Shop Filter ===
  // === UltraBarber v3.2.10: Bulletproof Standalone Print (NEVER Blank! Centered Color Logo + Shop Name Watermark + UltraBarber Corner Badge) ===
  function printBrandedDocumentV3210(docTitle, shopName, innerHtml) {
    const rawLogo = state.user?.logo_data_url || localStorage.getItem('ub_shop_logo') || '';
    const customLogo = (rawLogo && !String(rawLogo).includes('icon-192.png')) ? esc(rawLogo) : '';
    const safeShop = esc(shopName || state.user?.shop_name || 'Minha Barbearia');
    const nowBr = new Date().toLocaleString(window.UBMundo.local(), { dateStyle: 'short', timeStyle: 'short' });
    const oldFrame = document.getElementById('ubPrintIframeV3210');
    if (oldFrame) oldFrame.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'ubPrintIframeV3210';
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(docTitle)}</title>
      <style>
        @page { size: A4; margin: 0; }
        * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        body { margin: 0; padding: 15mm; font-family: Arial, Helvetica, sans-serif; color: #111; background: #fff; position: relative; min-height: 297mm; }
        .wm-layer { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none; z-index: 0; opacity: 0.085; text-align: center; padding: 20mm; }
        .wm-shop-name { font-size: 40pt; font-weight: 900; letter-spacing: 3px; text-transform: uppercase; color: #111; margin-bottom: 14px; line-height: 1.1; }
        .wm-logo { width: 245px; height: 245px; object-fit: contain; border-radius: 20px; }
        .sheet { position: relative; z-index: 1; }
        .doc-head { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 14px; }
        .shop-left { display: flex; align-items: center; gap: 10px; }
        .shop-left img { width: 44px; height: 44px; border-radius: 8px; object-fit: cover; border: 1px solid #94a3b8; }
        .shop-title { font-size: 14.5pt; font-weight: 800; color: #111; }
        .doc-sub { font-size: 9pt; color: #444; margin-top: 2px; }
        .ub-corner { display: flex; align-items: center; gap: 6px; font-size: 8.5pt; font-weight: 700; color: #333; }
        .ub-corner img { width: 28px; height: 28px; border-radius: 6px; object-fit: contain; }
        h4 { margin: 14px 0 6px; font-size: 10.5pt; text-transform: uppercase; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; color: #111; }
        .list { display: flex; flex-direction: column; gap: 5px; }
        .list-item { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 9.5pt; color: #111; background: rgba(255,255,255,0.72); }
        .muted { color: #475569; font-size: 9pt; }
        .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; border: 1px solid #111; font-size: 8pt; font-weight: 700; }
      </style></head><body>
      <div class="wm-layer">
        <div class="wm-shop-name">${safeShop}</div>
        ${customLogo ? `<img class="wm-logo" src="${customLogo}" alt="">` : ''}
      </div>
      <div class="sheet">
        <div class="doc-head">
          <div class="shop-left">
            ${customLogo ? `<img src="${customLogo}" alt="">` : ''}
            <div>
              <div class="shop-title">${safeShop}</div>
              <div class="doc-sub">${esc(docTitle)} · Emitido em ${esc(nowBr)}</div>
            </div>
          </div>
          <div class="ub-corner">
            <span>UltraBarber</span>
            <img src="/icon-192.png" alt="UltraBarber">
          </div>
        </div>
        ${innerHtml}
      </div></body></html>`);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch { window.print(); }
    }, 260);
  }

  function buildBrandedPrintShellV325(docTitle, shopName, innerHtml) {
    const logoUrl = state.user?.logo_data_url || localStorage.getItem('ub_shop_logo') || '/icon-192.png';
    const safeShop = esc(shopName || state.user?.shop_name || 'Minha Barbearia');
    const nowBr = new Date().toLocaleString(window.UBMundo.local(), { dateStyle: 'short', timeStyle: 'short' });
    return `
      <div class="print-doc-wrap">
        <div class="print-watermark-bg"><img src="${esc(logoUrl)}" alt="" onerror="this.src='/icon-192.png'"></div>
        <div class="print-doc-inner">
          <div class="print-doc-header">
            <div class="print-shop-brand">
              <img class="print-shop-logo" src="${esc(logoUrl)}" alt="" onerror="this.src='/icon-192.png'">
              <div>
                <div style="font-weight:800;font-size:0.95rem;">${safeShop}</div>
                <div class="muted" style="font-size:0.74rem;">${esc(docTitle)} · Emitido em ${esc(nowBr)}</div>
              </div>
            </div>
            <div class="print-ub-corner-icon" title="UltraBarber Oficial">
              <span>UltraBarber</span>
              <img src="/icon-192.png" alt="UltraBarber">
            </div>
          </div>
          ${innerHtml}
        </div>
      </div>`;
  }

  function openPrintCompletedServiceModalV325(ap, slot) {
    if (!$('detailModalTitle') || !$('detailModalBody')) return;
    const priceCents = Number(ap.price_cents || 0);
    const innerHtml = `
      <div class="list" style="margin-bottom:10px;">
        <div class="list-item"><strong>Cliente</strong><span>${esc(ap.client_name || 'Cliente')}</span></div>
        <div class="list-item"><strong>Serviço Realizado</strong><span>${esc(ap.service_name || 'Serviço')}</span></div>
        <div class="list-item"><strong>Barbeiro Responsável</strong><span>${esc(ap.barber_name || 'Barbeiro')}</span></div>
        <div class="list-item"><strong>Data / Horário</strong><span>${esc(slot?.dateBr || '')} · ${esc(slot?.hm || '')}–${esc(slot?.endHm || '')}</span></div>
        <div class="list-item"><strong>Status</strong><span class="badge badge-ok">FINALIZADO</span></div>
        ${priceCents > 0 ? `<div class="list-item"><strong>Valor Base</strong><strong style="color:var(--gold);">${fmtMoney(priceCents)}</strong></div>` : ''}
      </div>
      <p class="muted" style="font-size:0.74rem;text-align:center;margin:8px 0 0;">Comprovante de atendimento gerado pelo sistema da barbearia.</p>`;
    $('detailModalTitle').textContent = `🖨 Comprovante — ${ap.client_name || 'Atendimento'}`;
    $('detailModalBody').innerHTML = `
      <div class="no-print" style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:10px;">
        <button id="btnPrintSvcNow" type="button" class="btn btn-sm btn-primary">🖨 Imprimir Agora</button>
        <button type="button" class="btn btn-sm" data-close="modalDetail">Fechar</button>
      </div>
      ${buildBrandedPrintShellV325('Comprovante de Atendimento Finalizado', state.user?.shop_name, innerHtml)}`;
    $('btnPrintSvcNow')?.addEventListener('click', () => printBrandedDocumentV3210(`Comprovante — ${ap.client_name || 'Atendimento'}`, state.user?.shop_name, innerHtml));
    openModal('modalDetail');
  }

  function initSelfServiceSupportChatV3216() {
    const ANSWERS = {
      financeiro: '<strong>💳 Pagamento &amp; Planos:</strong><br>• O plano <strong>Free</strong> libera 15 dias completos grátis para testar.<br>• Planos pagos (<strong>Pro</strong>, <strong>Pro Master</strong> e <strong>Empresas</strong>) funcionam via Pix Oficial ou cobrança recorrente no valor exato do período (sem parcelamento no cartão).<br>• Se houve falha no pagamento ou comprovante pendente, clique em <em>Não — Abrir Reclamação</em> informando a data e o e-mail da conta.',
      desconto: '<strong>🏷️ Descontos &amp; Upgrade de Plano:</strong><br>• <strong>Semestral:</strong> 10% OFF automático (cobrança única a cada 6 meses).<br>• <strong>Anual:</strong> 18% OFF automático (cobrança única a cada 12 meses).<br>• Para aumentar seu plano, acesse <strong>Planos &amp; Config</strong> e selecione o novo plano desejado.',
      fila: '<strong>✂ Fila, Serviços &amp; Fiado:</strong><br>• Em <strong>Serviços</strong>, finalize ou cancele os atendimentos encerrados na ordem correta (o 1º pulsa mais forte).<br>• Vendas em <strong>Fiado (Pendente)</strong> vencem automaticamente em 30 dias e aparecem em <strong>Caixa &amp; Comissões → Débitos a Receber</strong> com botão <em>Quitar</em> e cobrança pronta no WhatsApp.',
      barbeiro: '<strong>🔐 Senha &amp; Portal do Barbeiro:</strong><br>• O barbeiro entra em <strong>/barber</strong> usando E-mail, CPF, Telefone ou QR Code + senha pessoal.<br>• Se esqueceu a senha, clique em <em>Esqueci minha senha</em> no portal do barbeiro — o código vai para o e-mail cadastrado e o dono recebe um alerta automático de segurança.',
      impressao: '<strong>🖨 Impressão &amp; Extrato:</strong><br>• Clique em <strong>🖨 Extrato</strong> (no Caixa ou no Portal do Barbeiro) e escolha <em>Escolher Meses</em> (1 ou vários meses), <em>De Dia X até Dia Y</em>, <em>Ano Todo</em> ou <em>Completo</em>.<br>• O documento imprime em A4 limpo com a marca d’água da barbearia e sem endereço de servidor.'
    };
    document.querySelectorAll('[data-sup-topic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-sup-topic');
        if ($('supAutoAnswerText')) $('supAutoAnswerText').innerHTML = ANSWERS[key] || '';
        $('supAutoAnswerBox')?.classList.remove('hidden');
        $('supportTicketForm')?.classList.add('hidden');
      });
    });
    $('btnSupResolvedYes')?.addEventListener('click', () => {
      $('supAutoAnswerBox')?.classList.add('hidden');
      closeModal('modalSupportChat');
      showToast('😊 Que ótimo! Ficamos felizes em ajudar.');
    });
    const showForm = () => {
      $('supAutoAssistant')?.classList.add('hidden');
      $('supportTicketForm')?.classList.remove('hidden');
    };
    $('btnSupResolvedNo')?.addEventListener('click', showForm);
    $('btnSupDirectComplaint')?.addEventListener('click', showForm);
    $('btnSupBackFaq')?.addEventListener('click', () => {
      $('supportTicketForm')?.classList.add('hidden');
      $('supAutoAssistant')?.classList.remove('hidden');
    });
    $('btnOpenSupportTicket')?.addEventListener('click', () => {
      $('supAutoAssistant')?.classList.remove('hidden');
      $('supAutoAnswerBox')?.classList.add('hidden');
      $('supportTicketForm')?.classList.add('hidden');
    });
  }

  function initCarouselArrowsAndDragV3210() {
    if (window.__ubCarouselV3215Bound) return;
    window.__ubCarouselV3215Bound = true;
    $('btnDayScrollLeft')?.addEventListener('click', () => { _daySlideIdx = Math.max(0, _daySlideIdx - 1); renderDayServicesV32(); });
    $('btnDayScrollRight')?.addEventListener('click', () => { _daySlideIdx += 1; renderDayServicesV32(); });
    $('btnOverScrollLeft')?.addEventListener('click', () => { _overSlideIdx = Math.max(0, _overSlideIdx - 1); renderDayServicesV32(); });
    $('btnOverScrollRight')?.addEventListener('click', () => { _overSlideIdx += 1; renderDayServicesV32(); });
    window.addEventListener('resize', () => renderDayServicesV32());
  }

  let _planEntTimer = null;
  let _planMasterRaf = null;
  function initPlanCardsFxV3210() {
    const masterCard = document.querySelector('#plansGrid .plan-card.plan-tier-master');
    if (masterCard && !masterCard.querySelector('.plan-fx-canvas')) {
      const cv = document.createElement('canvas');
      cv.className = 'plan-fx-canvas is-fireworks';
      masterCard.prepend(cv);
      const ctx = cv.getContext('2d');
      const sparks = [];
      let lastBurst = 0;
      const tick = (ts) => {
        if (!document.body.contains(cv)) return;
        const W = cv.clientWidth || 240, H = cv.clientHeight || 340;
        if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
        ctx.clearRect(0, 0, W, H);
        if (ts - lastBurst > 1300) {
          lastBurst = ts;
          const bx = W * (0.2 + Math.random() * 0.6), by = H * (0.1 + Math.random() * 0.22);
          const cols = ['#fde047', '#f59e0b', '#ffffff', '#fbbf24'];
          const col = cols[Math.floor(Math.random() * cols.length)];
          for (let i = 0; i < 14; i++) {
            const a = (Math.PI * 2 * i) / 14;
            const sp = 0.6 + Math.random() * 1.5;
            sparks.push({ x: bx, y: by, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, col });
          }
        }
        for (let i = sparks.length - 1; i >= 0; i--) {
          const s = sparks[i];
          s.x += s.vx; s.y += s.vy; s.vy += 0.025; s.life -= 0.02;
          if (s.life <= 0) { sparks.splice(i, 1); continue; }
          ctx.globalAlpha = s.life * 0.85;
          ctx.fillStyle = s.col;
          ctx.beginPath(); ctx.arc(s.x, s.y, 1.5, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
        _planMasterRaf = requestAnimationFrame(tick);
      };
      if (_planMasterRaf) cancelAnimationFrame(_planMasterRaf);
      _planMasterRaf = requestAnimationFrame(tick);
    }

    const entCard = document.querySelector('#plansGrid .plan-card.plan-tier-enterprise');
    if (entCard && !entCard.querySelector('.plan-fx-canvas')) {
      const cv = document.createElement('canvas');
      cv.className = 'plan-fx-canvas is-electric';
      entCard.prepend(cv);
      const ctx = cv.getContext('2d');
      const draw = () => {
        if (!document.body.contains(cv)) { clearInterval(_planEntTimer); return; }
        const W = cv.clientWidth || 268, H = cv.clientHeight || 368;
        if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
        ctx.clearRect(0, 0, W, H);
        const pad = 14;
        for (let k = 0; k < 4; k++) {
          const isL = k % 2 === 0;
          const x1 = isL ? pad : W - pad;
          const outX = isL ? pad - (5 + Math.random() * 8) : W - pad + (5 + Math.random() * 8);
          const y1 = pad + 20 + Math.random() * (H - pad * 2 - 60);
          const y2 = y1 + 26 + Math.random() * 40;
          ctx.beginPath(); ctx.moveTo(x1, y1);
          ctx.lineTo(outX, (y1 + y2) / 2); ctx.lineTo(x1, y2);
          ctx.strokeStyle = 'rgba(192, 132, 252, 0.8)'; ctx.lineWidth = 2.2;
          ctx.shadowColor = '#38bdf8'; ctx.shadowBlur = 10; ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x1, y1);
          ctx.lineTo(outX, (y1 + y2) / 2); ctx.lineTo(x1, y2);
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; ctx.stroke();
        }
      };
      draw();
      if (_planEntTimer) clearInterval(_planEntTimer);
      _planEntTimer = setInterval(draw, 130);
    }
  }

  function renderReceivablesV325() {
    const overBox = $('receivablesOverdueList');
    const upBox = $('receivablesUpcomingList');
    if (!overBox || !upBox) return;
    const pending = (state.sales || []).filter((s) => String(s.payment_status || '').toLowerCase() === 'pendente');
    const todayIso = new Date().toISOString().slice(0, 10);
    const overdue = [];
    const upcoming = [];

    pending.forEach((s) => {
      let due = String(s.due_date || '').slice(0, 10);
      if (!due && s.created_at) {
        const dt = new Date(s.created_at);
        if (!Number.isNaN(dt.getTime())) {
          dt.setDate(dt.getDate() + 30);
          due = dt.toISOString().slice(0, 10);
        }
      }
      const isOverdue = Boolean(due && due < todayIso);
      const entry = { s, due };
      if (isOverdue) overdue.push(entry);
      else upcoming.push(entry);
    });

    if ($('recOverdueBadge')) $('recOverdueBadge').textContent = `🔴 Vencidos: ${overdue.length}`;
    if ($('recUpcomingBadge')) $('recUpcomingBadge').textContent = `🟡 A Vencer: ${upcoming.length}`;

    const renderRow = ({ s, due }, isOver) => {
      const dueBr = due && due.length === 10 ? `${due.slice(8, 10)}/${due.slice(5, 7)}/${due.slice(0, 4)}` : '30 dias';
      const cli = state.clients.find((c) => Number(c.id) === Number(s.client_id));
      const phone = String(s.client_phone || cli?.phone || '').replace(/\D/g, '');
      const shop = state.user?.shop_name || 'Barbearia';
      const waMsg = encodeURIComponent(`Olá ${s.client_label}! Passando para lembrar do saldo pendente #${s.id} no valor de ${fmtMoney(s.total_cents)} na ${shop} (vencimento: ${dueBr}).`);
      const waHref = phone.length >= 10 ? `https://wa.me/55${phone}?text=${waMsg}` : `https://wa.me/?text=${waMsg}`;
      return `<div class="list-item" style="${isOver ? 'border-color:rgba(239,68,68,0.45);' : ''}">
        <div class="item-main">
          <div class="item-title">#${s.id} · ${esc(s.client_label)} · <strong style="color:${isOver ? '#fca5a5' : '#fde047'};">${fmtMoney(s.total_cents)}</strong></div>
          <div class="item-meta">Vencimento: <strong>${esc(dueBr)}</strong> · ${esc(String(s.payment_method || 'pix').toUpperCase())}${s.payment_notes ? ` · ${esc(s.payment_notes)}` : ''}</div>
        </div>
        <div class="item-actions">
          <button class="btn btn-sm btn-primary" data-pay-sale="${s.id}" type="button">✓ Quitar</button>
          <a class="btn btn-sm" href="${waHref}" target="_blank" rel="noopener">📲 Cobrar</a>
        </div>
      </div>`;
    };

    overBox.innerHTML = overdue.length ? overdue.map((x) => renderRow(x, true)).join('') : '<div class="muted" style="font-size:0.8rem;">Nenhum débito vencido. 🎉</div>';
    upBox.innerHTML = upcoming.length ? upcoming.map((x) => renderRow(x, false)).join('') : '<div class="muted" style="font-size:0.8rem;">Nenhum débito a vencer.</div>';
  }

  function syncMultiShopFilterV325() {
    const sel = $('agendaShopFilter');
    if (!sel) return;
    const units = Array.isArray(state.user?.units) ? state.user.units.filter((u) => u && u.name) : [];
    const barberShops = Array.from(new Set((state.barbers || []).map((b) => String(b.unit_name || b.shop_name || '').trim()).filter(Boolean)));
    const shopNames = units.length >= 2 ? units.map((u) => u.name) : (barberShops.length >= 2 ? barberShops : []);
    if (shopNames.length < 2) {
      sel.classList.add('hidden');
      sel.innerHTML = '';
      return;
    }
    const prev = sel.value;
    sel.classList.remove('hidden');
    sel.innerHTML = `<option value="">Todas as Barbearias (${shopNames.length})</option>` + shopNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    if (prev && shopNames.includes(prev)) sel.value = prev;
    if (!sel.dataset.v325Bound) {
      sel.dataset.v325Bound = '1';
      sel.addEventListener('change', () => {
        const chosen = sel.value;
        const activeBarbers = state.barbers.filter((b) => b.active && (!chosen || (b.unit_name || b.shop_name || '') === chosen));
        $('filterBarber').innerHTML = `<option value="">Todos barbeiros</option>` + activeBarbers.map((b) => `<option value="${b.id}">[${esc(b.barber_code)}] ${esc(b.name)} (${b.commission_pct}%)</option>`).join('');
        refreshAll();
      });
    }
  }

  // Wrap boot so Owner Desktop Mode auto-enters PRO MASTER without password prompt + Instant Zero-F5 Auto-Update!
  const _origBoot = boot;
  let _knownServerVer = null;
  let _knownAssetsHash = null;
  let _autoReloadingV327 = false;
  async function triggerSilentZeroF5UpdateV327() {
    if (_autoReloadingV327) return;
    _autoReloadingV327 = true;
    try {
      const activeBtn = document.querySelector('.tab-btn.active');
      if (activeBtn && activeBtn.dataset.tab) {
        sessionStorage.setItem('ub_restore_tab', activeBtn.dataset.tab);
      }
      if ('caches' in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
    } catch {}
    ubReloadWhenIdle();
  }
  async function bootV21() {
    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.update().catch(() => {}))).catch(() => {});
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (_knownServerVer && ubHadServiceWorker) triggerSilentZeroF5UpdateV327();
        });
      }
      const h = await api('/health');
      if (h && h.version) _knownServerVer = h.version;
      if (h && h.assets_hash) _knownAssetsHash = h.assets_hash;
      if (h && h.owner_desktop_unlock) {
        v21OwnerDesktopBypass = true;
        const meCheck = await api('/api/auth/me').catch(() => ({ authenticated: false }));
        if (!meCheck.authenticated) {
          await api('/api/auth/owner-desktop', { method: 'POST', body: '{}' }).catch(() => {});
        }
      }
    } catch {}
    await _origBoot();
    try {
      let savedTab = sessionStorage.getItem('ub_restore_tab');
      if (savedTab) {
        sessionStorage.removeItem('ub_restore_tab');
        if (savedTab === 'estoque') savedTab = 'equipe';
        if (savedTab === 'agenda') savedTab = 'comanda';
        document.querySelector(`.tab-btn[data-tab="${savedTab}"]`)?.click();
      }
      // Guard: never leave app screen blank with zero visible tab panels
      const visiblePanel = document.querySelector('#appView .tab-panel:not(.hidden)');
      if (!visiblePanel) {
        document.querySelector('.tab-btn[data-tab="comanda"]')?.click();
        $('panel-comanda')?.classList.remove('hidden');
      }
    } catch {}
    document.body.classList.toggle('is-auth-screen', !$('authView')?.classList.contains('hidden'));
    applyV21BrandExtras();
    applyShopStylePrefs();
    syncShopPreviewBox();
    const savedCol = localStorage.getItem('ub_custom_solid_color');
    if (savedCol) {
      if ($('setBrandColor')) $('setBrandColor').value = savedCol;
      ['shopTitleHeader', 'shopPreviewText'].forEach((id) => {
        const el = $(id);
        if (el) { el.className = 'brand-shop-title'; el.style.background = 'none'; el.style.color = savedCol; }
      });
    }
    const savedMargin = localStorage.getItem('ub_global_margin');
    if (savedMargin && $('stockProfitMargin') && $('chkGlobalMargin')) {
      $('chkGlobalMargin').checked = true;
      $('stockProfitMargin').value = savedMargin;
    }
    initSeasonalChristmas();
    initCleanNaturalSnowV26(); // Clean gentle snowfall ONLY (no floating mounds!)
    initBirthdayWidget();
    updateCashEyeSvg();
    applyRolling1YearDateBounds();
    syncAgendaClientLock();
    syncStockQuickPick();
    const planLow = String(state.user?.plan || state.license?.effective_plan || 'free').toLowerCase();
    $('homeUpgradeCta')?.classList.toggle('hidden', planLow.includes('master') || planLow.includes('enterprise'));
    const activeB = state.barbers.filter((b) => b.active);
    if (activeB[0] && $('saleBarberSearch')) {
      $('saleBarberSearch').value = `01 — ${activeB[0].name}`;
      $('saleBarberSearch').dataset.lockedSelection = '1';
      if ($('saleBarberSelect')) $('saleBarberSelect').value = String(activeB[0].id);
      if ($('saleBarberCode')) { $('saleBarberCode').value = activeB[0].name; $('saleBarberCode').disabled = true; }
    }
    syncDiscountVisibilityAndClamp();
    syncFinishBtnLabel();
    syncFiadoBox();
    syncFiadoPhoneVisibility();
    syncSplitPayLabelsAndRemainder();
    renderMonthlyCalendar();
    renderClientsV26();
    renderInsigniasShowcaseV211();
    if (state.user) {
      loadTopClientsPodiumV30();
      loadPartnersV29();
      window.dispatchEvent(new CustomEvent('ub:authenticated'));
    }
    initSeasonalHomePromoV210();
    applyTwaPlayBillingComplianceV30();
    checkVersionPolicyV30();
    startNexusResilientConnectorV31();
    initDayServicesV32();
    initCarouselArrowsAndDragV3210();
    initSelfServiceSupportChatV3216();
    if (state.user) loadOwnerSecurityAlertsV321();
    loadVerifiedReviewsMarquee();
    setTimeout(() => { applyPlanCycleDiscountUI(); initPlanCardsFxV3210(); }, 450);

    // === v6.8.0: Header Bell (red shake / green calm), Profile & Blurred Onboarding Modal, Clients A-Z / Debts / Import / Prepay-All / Edit Photo ===
    function syncBellVisualV68() {
      const btn = $('btnNotifications');
      const badge = $('notifBadge');
      if (!btn || !badge) return;
      const cnt = parseInt(badge.textContent || '0', 10) || 0;
      btn.classList.toggle('has-unread', cnt > 0);
      btn.classList.toggle('all-read', cnt === 0);
    }
    syncBellVisualV68();
    if ($('notifBadge') && typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncBellVisualV68).observe($('notifBadge'), { childList: true, characterData: true, subtree: true });
    }
    if (state.user) $('btnOpenProfile')?.classList.remove('hidden');

    let profCodeTimerInt = null;
    let profCodeVal = '';
    let profOnboardingRequired = false;
    let profPosition = null;
    let profDraftTimer = null;

    function lockProfCodeBox() {
      if (profCodeTimerInt) { clearInterval(profCodeTimerInt); profCodeTimerInt = null; }
      profCodeVal = '';
      if ($('profCodeValue')) $('profCodeValue').textContent = '';
      if ($('profRevealCodePwd')) $('profRevealCodePwd').value = '';
      $('profRevealCodeErr')?.classList.add('hidden');
      $('profCodeUnlocked')?.classList.add('hidden');
      $('profCodeLocked')?.classList.remove('hidden');
    }

    async function openProfileModalV68(isOnboarding = false) {
      profOnboardingRequired = Boolean(isOnboarding);
      lockProfCodeBox();
      $('profileReviewStep')?.classList.add('hidden');
      $('profileEditStep')?.classList.remove('hidden');
      $('profErrorBox')?.classList.add('hidden');
      if ($('profileModalTitle')) {
        $('profileModalTitle').textContent = isOnboarding
          ? 'Finalizar cadastro'
          : '👤 Perfil do Gerente & Barbearia';
      }
      if ($('profileModalSub')) {
        $('profileModalSub').textContent = isOnboarding
          ? 'Passo 3 de 3. Seu e-mail já está confirmado e o aplicativo já é seu. Faltam só estes dados; o resto você completa depois, em Perfil.'
          : 'Gerencie seus dados pessoais, verificação de e-mail, código único, Pix e dados da barbearia.';
      }
      // Pre-populate email & badge immediately from state.user so it NEVER gets stuck on "Verificando..."
      if (state.user) {
        if ($('profPrimaryEmail')) $('profPrimaryEmail').textContent = state.user.email || '';
        const bInit = $('profEmailStatusBadge');
        if (bInit) {
          const isVer = state.user.email_verified !== false;
          bInit.textContent = isVer ? '✅ Verificado' : '⚠ Não verificado';
          bInit.className = isVer ? 'badge ok' : 'badge';
        }
      }
      // Country-aware Document & Payment labels (BR vs PT/EU vs US vs Intl)
      const geoCountry = (window.UB_GEO_BILLING && window.UB_GEO_BILLING.country) || 'BR';
      if ($('profPixLabel')) {
        $('profPixLabel').textContent = geoCountry === 'BR'
          ? 'Chave Pix Principal (CPF, Tel, E-mail ou Aleatória)'
          : (geoCountry === 'PT' ? 'MB WAY / IBAN Principal' : (geoCountry === 'US' ? 'Zelle / ACH / Card Link' : 'IBAN / Local Transfer Key'));
      }
      if ($('profExtraPixLabel')) {
        $('profExtraPixLabel').textContent = geoCountry === 'BR' ? 'Chaves Pix Extras' : 'Extra Transfer Keys';
      }
      try {
        const r = await api('/api/profile');
        const p = r.profile || {};
        const d = (!p.onboarding_completed && p.draft) ? p.draft : {};
        if ($('profPrimaryEmail')) $('profPrimaryEmail').textContent = p.email || '';
        const b = $('profEmailStatusBadge');
        if (b) {
          b.textContent = p.email_verified ? '✅ Verificado' : '⚠ Não verificado';
          b.className = p.email_verified ? 'badge ok' : 'badge';
        }
        $('btnProfSendVerifyEmail')?.classList.toggle('hidden', Boolean(p.email_verified));
        $('btnProfEmailMyCode')?.classList.toggle('hidden', !p.code_reveal_locked);
        // While the sign-up is being finished the code is shown ready; later it needs the password.
        const fresh = profOnboardingRequired && Boolean(p.shop_access_code);
        $('profCodeFresh')?.classList.toggle('hidden', !fresh);
        $('profCodeLocked')?.classList.toggle('hidden', fresh);
        if ($('profCodeFreshValue')) $('profCodeFreshValue').textContent = fresh ? p.shop_access_code : '';
        $('profNewPwdWrap')?.classList.toggle('hidden', p.has_password !== false);
        if ($('profNewPwd')) $('profNewPwd').value = '';
        // Only the essential fields appear in the sign-up; the others stay in the profile.
        ['profCpf', 'profBirthDate', 'profMapsUrl', 'profExtraPix', 'profBankInfo', 'profCardUrl', 'profWaGreeting'].forEach((id) => $(id)?.closest('label')?.classList.toggle('hidden', profOnboardingRequired));
        if ($('btnProfReviewNext')) $('btnProfReviewNext').textContent = profOnboardingRequired ? 'Finalizar cadastro' : 'Revisar e Confirmar →';
        if ($('profName')) $('profName').value = d.name ?? p.name ?? '';
        if ($('profCpf')) $('profCpf').value = d.cpf ?? p.cpf ?? '';
        if ($('profBirthDate')) $('profBirthDate').value = d.birth_date ?? p.birth_date ?? '';
        if ($('profPhone')) $('profPhone').value = d.phone ?? p.phone ?? '';
        if ($('profRecoveryPhone')) $('profRecoveryPhone').value = d.recovery_phone ?? p.recovery_phone ?? '';
        if ($('profRecoveryEmail')) $('profRecoveryEmail').value = d.recovery_email ?? p.recovery_email ?? '';
        if ($('profShopName')) $('profShopName').value = d.shop_name ?? (p.shop_name === 'Minha Barbearia' && !p.onboarding_completed ? '' : p.shop_name) ?? '';
        if ($('profAddress')) $('profAddress').value = d.address ?? p.address ?? '';
        if ($('profMapsUrl')) $('profMapsUrl').value = d.maps_url ?? p.maps_url ?? '';
        if ($('profShopWa')) $('profShopWa').value = d.owner_whatsapp ?? p.owner_whatsapp ?? '';
        if ($('profPhoneIsPix')) $('profPhoneIsPix').checked = Boolean(d.phone_is_pix ?? p.phone_is_pix);
        if ($('profInDirectory')) $('profInDirectory').checked = p.in_directory !== false;
        profPosition = null;
        if ($('profPositionMsg')) $('profPositionMsg').textContent = p.has_position ? 'Ponto já marcado.' : '';
        if ($('profPixKey')) $('profPixKey').value = d.pix_key ?? p.pix_key ?? '';
        if ($('profExtraPix')) $('profExtraPix').value = d.extra_pix ?? (Array.isArray(p.extra_pix_keys) ? p.extra_pix_keys.join(', ') : '');
        if ($('profMaxPixInfo')) $('profMaxPixInfo').textContent = `Até ${p.max_pix_keys || 1} chave(s) no plano ${String(p.plan || 'free').toUpperCase()}`;
        if ($('profBankInfo')) $('profBankInfo').value = d.bank_account_info ?? p.bank_account_info ?? '';
        if ($('profCardUrl')) $('profCardUrl').value = d.card_checkout_url ?? p.card_checkout_url ?? '';
        if ($('profWaGreeting')) {
          const slugUrl = `${window.location.origin}/agendar/${p.public_slug || ''}`;
          $('profWaGreeting').value = d.whatsapp_greeting_msg ?? (p.whatsapp_greeting_msg || `Olá! Seja bem-vindo! Agende seu horário online aqui: ${slugUrl}`);
        }
      } catch {}
      $('profileModal')?.classList.remove('hidden');
    }
    window.ubOpenProfileModal = openProfileModalV68;

    $('btnOpenProfile')?.addEventListener('click', () => openProfileModalV68(false));
    $('btnCloseProfileModal')?.addEventListener('click', () => {
      lockProfCodeBox();
      $('profileModal')?.classList.add('hidden');
    });
    $('profPhoneIsPix')?.addEventListener('change', () => {
      if ($('profPhoneIsPix')?.checked && $('profShopWa')?.value && $('profPixKey')) {
        $('profPixKey').value = $('profShopWa').value.trim();
      }
    });
    $('btnCopyFreshCode')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText($('profCodeFreshValue').textContent); showToast('Código copiado.'); } catch { showToast('Anote o código que aparece na tela.'); } });
    $('btnPixFromEmail')?.addEventListener('click', () => { $('profPhoneIsPix').checked = false; $('profPixKey').value = ($('profPrimaryEmail')?.textContent || '').trim(); $('profPixKey').dispatchEvent(new Event('input', { bubbles: true })); });
    $('btnProfPosition')?.addEventListener('click', () => {
      const msg = $('profPositionMsg');
      if (!navigator.geolocation) { msg.textContent = 'Este aparelho não informa a localização.'; return; }
      msg.textContent = 'Procurando...';
      navigator.geolocation.getCurrentPosition(
        (p) => { profPosition = { lat: p.coords.latitude, lng: p.coords.longitude }; msg.textContent = 'Ponto marcado. Salve o perfil para valer.'; },
        () => { msg.textContent = 'Permita a localização no navegador e tente de novo. Sem isso, usamos o endereço.'; },
        { enableHighAccuracy: true, timeout: 12000 }
      );
    });
    $('profileForm')?.addEventListener('input', () => {
      if (!profOnboardingRequired) return;
      clearTimeout(profDraftTimer);
      profDraftTimer = setTimeout(() => {
        api('/api/profile/draft', {
          method: 'PUT',
          body: JSON.stringify({
            name: $('profName')?.value || '',
            cpf: $('profCpf')?.value || '',
            birth_date: $('profBirthDate')?.value || '',
            phone: $('profPhone')?.value || '',
            recovery_phone: $('profRecoveryPhone')?.value || '',
            recovery_email: $('profRecoveryEmail')?.value || '',
            shop_name: $('profShopName')?.value || '',
            address: $('profAddress')?.value || '',
            maps_url: $('profMapsUrl')?.value || '',
            owner_whatsapp: $('profShopWa')?.value || '',
            phone_is_pix: Boolean($('profPhoneIsPix')?.checked),
            pix_key: $('profPixKey')?.value || '',
            extra_pix: $('profExtraPix')?.value || '',
            bank_account_info: $('profBankInfo')?.value || '',
            card_checkout_url: $('profCardUrl')?.value || '',
            whatsapp_greeting_msg: $('profWaGreeting')?.value || ''
          })
        }).catch(() => {});
      }, 900);
    });
    $('btnProfSendVerifyEmail')?.addEventListener('click', async () => {
      const email = ($('profPrimaryEmail')?.textContent || '').trim();
      if (!email) return;
      try {
        const r = await api('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) });
        showToast(r.message || '📧 Link de verificação enviado!');
      } catch (err) { showToast(err.message || 'Erro ao enviar verificação.'); }
    });
    $('btnProfToggleChangeEmail')?.addEventListener('click', () => $('profChangeEmailBox')?.classList.toggle('hidden'));
    $('btnProfConfirmChangeEmail')?.addEventListener('click', async () => {
      try {
        const r = await api('/api/profile/change-email', {
          method: 'POST',
          body: JSON.stringify({
            new_email: $('profNewEmailInput')?.value || '',
            password: $('profChangeEmailPwd')?.value || '',
            access_code: ($('profChangeEmailCode')?.value || '').trim().toUpperCase()
          })
        });
        showToast(r.message || 'E-mail atualizado!');
        $('profChangeEmailBox')?.classList.add('hidden');
        openProfileModalV68(profOnboardingRequired);
      } catch (err) { showToast(err.message || 'Erro ao alterar e-mail.'); }
    });
    $('btnProfRevealCode')?.addEventListener('click', async () => {
      const pwd = $('profRevealCodePwd')?.value || '';
      const errEl = $('profRevealCodeErr');
      errEl?.classList.add('hidden');
      if (!pwd) { if (errEl) { errEl.textContent = 'Digite sua senha.'; errEl.classList.remove('hidden'); } return; }
      try {
        const r = await api('/api/settings/reveal-access-code', { method: 'POST', body: JSON.stringify({ password: pwd }) });
        profCodeVal = r.shop_access_code || '';
        if ($('profCodeValue')) $('profCodeValue').textContent = profCodeVal;
        if ($('profRevealCodePwd')) $('profRevealCodePwd').value = '';
        $('profCodeLocked')?.classList.add('hidden');
        $('profCodeUnlocked')?.classList.remove('hidden');
        let rem = 180;
        const tick = () => {
          const mm = String(Math.floor(rem / 60)).padStart(2, '0');
          const ss = String(rem % 60).padStart(2, '0');
          if ($('profCodeTimer')) $('profCodeTimer').textContent = `Oculta em ${mm}:${ss} (ou ao copiar)`;
        };
        tick();
        if (profCodeTimerInt) clearInterval(profCodeTimerInt);
        profCodeTimerInt = setInterval(() => { rem -= 1; if (rem <= 0) { lockProfCodeBox(); return; } tick(); }, 1000);
      } catch (err) {
        if (errEl) { errEl.textContent = err.message || 'Senha incorreta.'; errEl.classList.remove('hidden'); }
        if (/3 tentativas|bloqueada/i.test(err.message || '')) $('btnProfEmailMyCode')?.classList.remove('hidden');
      }
    });
    $('btnProfEmailMyCode')?.addEventListener('click', async () => {
      try {
        const r = await api('/api/profile/email-my-code', { method: 'POST', body: '{}' });
        showToast(r.message || '📧 Código enviado para seu e-mail!');
        $('btnProfEmailMyCode')?.classList.add('hidden');
      } catch (err) { showToast(err.message || 'Erro ao enviar código.'); }
    });
    $('btnProfCopyCode')?.addEventListener('click', async () => {
      if (profCodeVal) { try { await navigator.clipboard.writeText(profCodeVal); } catch {} }
      lockProfCodeBox();
      showToast('✅ Código copiado! Ocultado novamente por segurança.');
    });
    $('btnProfHideCode')?.addEventListener('click', lockProfCodeBox);

    $('btnProfReviewNext')?.addEventListener('click', () => {
      const errBox = $('profErrorBox');
      errBox?.classList.add('hidden');
      const nameVal = ($('profName')?.value || '').trim();
      const shopVal = ($('profShopName')?.value || '').trim();
      const missing = [];
      if (!nameVal) { missing.push('Nome Completo'); $('profName').style.borderColor = '#ef4444'; } else { $('profName').style.borderColor = ''; }
      if (!shopVal) { missing.push('Nome da Barbearia'); $('profShopName').style.borderColor = '#ef4444'; } else { $('profShopName').style.borderColor = ''; }
      if (missing.length) {
        if (errBox) { errBox.textContent = `Revise os dados obrigatórios em vermelho: ${missing.join(', ')}.`; errBox.classList.remove('hidden'); }
        return;
      }
      if (profOnboardingRequired) {
        const needsPwd = !$('profNewPwdWrap').classList.contains('hidden') && $('profNewPwd').value.length < 6;
        const noPhone = ($('profPhone')?.value || '').replace(/\D/g, '').length < 10;
        if (needsPwd || noPhone) {
          errBox.textContent = needsPwd ? 'Crie uma senha com pelo menos 6 letras ou números.' : 'Coloque seu telefone com DDD. Ele recupera sua conta se você perder o e-mail.';
          errBox.classList.remove('hidden'); $(needsPwd ? 'profNewPwd' : 'profPhone').focus();
          return;
        }
        $('btnProfFinalSave').click();
        return;
      }
      const lines = [
        `<strong>Nome:</strong> ${esc(nameVal)}`,
        `<strong>Barbearia:</strong> ${esc(shopVal)}`,
        `<strong>WhatsApp da Barbearia:</strong> ${esc($('profShopWa')?.value || 'Não informado')}`,
        `<strong>Endereço:</strong> ${esc($('profAddress')?.value || 'Não informado')}`,
        `<strong>Google Maps:</strong> ${esc($('profMapsUrl')?.value || 'Não informado')}`,
        `<strong>Chave Pix Principal:</strong> ${esc($('profPixKey')?.value || 'Não informada')}`,
        `<strong>E-mail de Recuperação:</strong> ${esc($('profRecoveryEmail')?.value || 'Não informado')}`,
        `<strong>Link de Cartão:</strong> ${esc($('profCardUrl')?.value || 'Não informado')}`
      ];
      if ($('profileReviewSummary')) $('profileReviewSummary').innerHTML = lines.join('<br>');
      $('profileEditStep')?.classList.add('hidden');
      $('profileReviewStep')?.classList.remove('hidden');
    });
    $('btnProfBackEdit')?.addEventListener('click', () => {
      $('profileReviewStep')?.classList.add('hidden');
      $('profileEditStep')?.classList.remove('hidden');
    });
    $('btnProfFinalSave')?.addEventListener('click', async () => {
      const btn = $('btnProfFinalSave');
      if (btn) { btn.disabled = true; btn.textContent = 'Salvando...'; }
      try {
        const extraPix = ($('profExtraPix')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
        const r = await api('/api/profile', {
          method: 'PUT',
          body: JSON.stringify({
            name: $('profName')?.value || '',
            cpf: $('profCpf')?.value || '',
            birth_date: $('profBirthDate')?.value || '',
            phone: $('profPhone')?.value || '',
            recovery_phone: $('profRecoveryPhone')?.value || '',
            recovery_email: $('profRecoveryEmail')?.value || '',
            shop_name: $('profShopName')?.value || '',
            address: $('profAddress')?.value || '',
            maps_url: $('profMapsUrl')?.value || '',
            owner_whatsapp: $('profShopWa')?.value || '',
            phone_is_pix: Boolean($('profPhoneIsPix')?.checked),
            pix_key: $('profPixKey')?.value || '',
            extra_pix_keys: extraPix,
            bank_account_info: $('profBankInfo')?.value || '',
            card_checkout_url: $('profCardUrl')?.value || '',
            whatsapp_greeting_msg: $('profWaGreeting')?.value || '',
            new_password: $('profNewPwd')?.value || undefined,
            in_directory: Boolean($('profInDirectory')?.checked),
            position: profPosition
          })
        });
        showToast(r.message || '✅ Perfil salvo com sucesso!');
        lockProfCodeBox();
        $('profileModal')?.classList.add('hidden');
        if (window.location.search.includes('welcome=1')) {
          try { history.replaceState({}, '', '/'); } catch {}
        }
        await boot();
      } catch (err) {
        showToast(err.message || 'Erro ao salvar perfil.');
        const errShown = $('profErrorBox'); if (errShown) { errShown.textContent = err.message; errShown.classList.remove('hidden'); }
        $('profileReviewStep')?.classList.add('hidden'); $('profileEditStep')?.classList.remove('hidden');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '✅ Confirmar e Salvar'; }
      }
    });

    if (state.user && (state.user.onboarding_completed === false || new URLSearchParams(window.location.search).get('welcome') === '1')) {
      setTimeout(() => openProfileModalV68(true), 350);
    }

    $('chkFilterClientDebts')?.addEventListener('change', () => {
      if ($('clientSortSelect')) $('clientSortSelect').value = 'name';
      const onlyDebts = Boolean($('chkFilterClientDebts')?.checked);
      const listEl = $('clientsList');
      if (!listEl) return;
      renderClientsV26();
      if (onlyDebts) {
        const debtClients = (state.clients || [])
          .filter((c) => (Number(c.pending_cents) || 0) > 0 || (Number(c.cancel_debt_cents) || 0) > 0)
          .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
        listEl.innerHTML = debtClients.length
          ? debtClients.map((c) => {
              const totalDebt = (Number(c.pending_cents) || 0) + (Number(c.cancel_debt_cents) || 0);
              return `<div class="list-item" style="border-color:rgba(248,113,113,0.45);">
                <div>
                  <div class="item-title">${esc(c.name)} <span class="badge" style="background:rgba(239,68,68,0.2);color:#fca5a5;">Débito: ${money(totalDebt)}</span></div>
                  <div class="item-meta">${esc(c.phone || 'Sem telefone')}</div>
                </div>
                <div class="item-actions">
                  <button type="button" class="btn btn-sm" data-v68-edit-cli="${c.id}">✏️ Editar Ficha</button>
                </div>
              </div>`;
            }).join('')
          : '<div class="muted" style="padding:12px;">Nenhum cliente com débito em aberto!</div>';
      }
    });

    $('btnRequirePrepayAll')?.addEventListener('click', async () => {
      const ok = typeof showUbMiniDialog === 'function'
        ? await showUbMiniDialog('Exigir Pré-Pagamento para Todos', 'Tem certeza que deseja colocar a exigência de pagamento antecipado para todos os clientes?', { confirmText: 'Sim, exigir de todos', cancelText: 'Não' })
        : false;
      if (!ok) return;
      try {
        const r = await api('/api/clients/prepay-all', { method: 'POST', body: JSON.stringify({ require_all: true }) });
        showToast(r.message || '✅ Pagamento antecipado ativado para todos os clientes!');
        await boot();
      } catch (err) { showToast(err.message || 'Erro ao atualizar pré-pagamento.'); }
    });

    $('btnImportContacts')?.addEventListener('click', () => $('importContactsFile')?.click());
    $('importContactsFile')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = [];
      if (/BEGIN:VCARD/i.test(text)) {
        const cards = text.split(/BEGIN:VCARD/i).slice(1);
        for (const c of cards) {
          const fn = (c.match(/^FN[^:]*:(.+)$/mi)?.[1] || '').trim();
          const tel = (c.match(/^TEL[^:]*:(.+)$/mi)?.[1] || '').trim();
          const em = (c.match(/^EMAIL[^:]*:(.+)$/mi)?.[1] || '').trim();
          if (fn) parsed.push({ name: fn, phone: tel, email: em });
        }
      } else {
        const lines = text.split(/\r?\n/).filter((l) => l.trim());
        for (const line of lines) {
          if (/^nome[,;]/i.test(line)) continue;
          const cols = line.split(/[;,]/).map((s) => s.replace(/^"|"$/g, '').trim());
          if (cols[0]) parsed.push({ name: cols[0], phone: cols[1] || '', email: cols[2] || '' });
        }
      }
      e.target.value = '';
      if (!parsed.length) { showToast('Nenhum contato válido encontrado no arquivo (.vcf ou .csv).'); return; }
      try {
        const r = await api('/api/clients/import', { method: 'POST', body: JSON.stringify({ clients: parsed }) });
        showToast(`📥 ${r.imported || parsed.length} contato(s) importado(s) com sucesso!`);
        await boot();
      } catch (err) { showToast(err.message || 'Erro ao importar contatos.'); }
    });

    let editCliAvatarData = '';
    function openEditClientModalV68(cid) {
      const c = (state.clients || []).find((x) => Number(x.id) === Number(cid));
      if (!c) return;
      editCliAvatarData = c.avatar_data_url || '';
      if ($('editCliId')) $('editCliId').value = c.id;
      if ($('editCliNameReadonly')) $('editCliNameReadonly').textContent = c.name || '';
      const createdFmt = c.created_at ? new Date(c.created_at).toLocaleDateString(window.UBMundo.local()) : '—';
      if ($('editCliMetaReadonly')) $('editCliMetaReadonly').textContent = `Cadastrado em: ${createdFmt} · Visitas: ${c.total_visits || 0}`;
      if ($('editCliAvatarPreview')) $('editCliAvatarPreview').src = editCliAvatarData || '/icon-192.png';
      if ($('editCliPhone')) $('editCliPhone').value = c.phone || '';
      if ($('editCliPhone2')) $('editCliPhone2').value = c.phone2 || '';
      if ($('editCliCpf')) $('editCliCpf').value = c.cpf || '';
      if ($('editCliNotes')) $('editCliNotes').value = c.notes || '';
      $('editClientProfileModal')?.classList.remove('hidden');
    }
    window.ubOpenEditClientModal = openEditClientModalV68;
    document.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-v68-edit-cli]');
      if (btn) openEditClientModalV68(btn.getAttribute('data-v68-edit-cli'));
    });
    $('btnCancelEditCli')?.addEventListener('click', () => $('editClientProfileModal')?.classList.add('hidden'));
    $('editCliAvatarUpload')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        editCliAvatarData = String(rd.result || '');
        if ($('editCliAvatarPreview')) $('editCliAvatarPreview').src = editCliAvatarData;
      };
      rd.readAsDataURL(f);
    });
    $('editClientProfileForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cid = $('editCliId')?.value;
      if (!cid) return;
      try {
        await api(`/api/clients/${cid}/profile`, {
          method: 'PUT',
          body: JSON.stringify({
            phone: $('editCliPhone')?.value || '',
            phone2: $('editCliPhone2')?.value || '',
            cpf: $('editCliCpf')?.value || '',
            notes: $('editCliNotes')?.value || '',
            avatar_data_url: editCliAvatarData
          })
        });
        $('editClientProfileModal')?.classList.add('hidden');
        showToast('✅ Ficha do cliente atualizada!');
        await boot();
      } catch (err) { showToast(err.message || 'Erro ao salvar ficha do cliente.'); }
    });

    // === v6.9.0: Next-Client 15/10/5-min Alert (10s auto-dismiss), Interactive Topbar Tour, Extra Card Links & Duplicate Pix Guard ===
    $('btnCloseNextClientAlert')?.addEventListener('click', () => $('ubNextClientAlert')?.classList.add('hidden'));
    const _alertedMilestones = new Set();
    let _nextAlertHideTimer = null;
    function showNextClientBannerV69(msg) {
      const box = $('ubNextClientAlert');
      const txt = $('ubNextClientAlertText');
      if (!box || !txt) return;
      txt.textContent = msg;
      box.classList.remove('hidden');
      clearTimeout(_nextAlertHideTimer);
      _nextAlertHideTimer = setTimeout(() => box.classList.add('hidden'), 10000);
    }
    function checkNextClientMilestonesV69() {
      const appts = state.allAppointments || state.appointments || [];
      if (!appts.length) return;
      const nowMs = Date.now();
      for (const a of appts) {
        if (!a || a.status === 'cancelado' || a.status === 'concluido') continue;
        const tMs = Date.parse(String(a.scheduled_at || '').replace(' ', 'T'));
        if (!Number.isFinite(tMs)) continue;
        const diffMin = Math.round((tMs - nowMs) / 60000);
        for (const m of [15, 10, 5]) {
          if (diffMin <= m && diffMin >= m - 1) {
            const key = `${a.id}:${m}`;
            if (!_alertedMilestones.has(key)) {
              _alertedMilestones.add(key);
              const hm = String(a.scheduled_at || '').slice(11, 16);
              showNextClientBannerV69(`Próximo cliente em ${m} min: ${a.client_label || a.client_name || 'Cliente'} · ${a.service_name || 'Atendimento'} às ${hm}`);
              return;
            }
          }
        }
      }
    }
    setInterval(() => { if (!document.hidden) checkNextClientMilestonesV69(); }, 30000);

    // Interactive Guided Tour across Topbar buttons
    $('btnStartInteractiveTour')?.addEventListener('click', () => {
      closeModal('modalTour');
      const steps = [
        { id: 'btnOpenViewAsClient', title: '👁 Ver como Cliente', desc: 'Aqui você visualiza exatamente como o cliente verá sua barbearia. Todos os dados preenchidos são atualizados automaticamente para o cliente.' },
        { id: 'btnSupport', title: '💛 Apoiar o Projeto', desc: 'Por aqui você pode apoiar o projeto com uma doação opcional, revertida em melhorias e novas funcionalidades.' },
        { id: 'btnRate', title: '⭐ Avaliar', desc: 'Envie sua avaliação oficial — ela fica vinculada automaticamente ao e-mail da sua conta logada.' },
        { id: 'btnOpenProfile', title: '👤 Perfil', desc: 'Gerencie seus dados pessoais, verificação de e-mail, Código Único protegido por senha, chaves Pix e dados da barbearia.' },
        { id: 'btnNotifications', title: '🔔 Notificações', desc: 'Sininho vermelho balançando indica avisos pendentes; verde quieto indica tudo lido.' }
      ].filter((s) => $(s.id) && !$(s.id).classList.contains('hidden'));
      if (!steps.length) return;
      let idx = 0;
      let pop = document.getElementById('ubTourPopover');
      if (!pop) {
        pop = document.createElement('div');
        pop.id = 'ubTourPopover';
        pop.style.cssText = 'position:fixed;bottom:22px;right:20px;z-index:9998;max-width:340px;background:#0f172a;border:2px solid #facc15;border-radius:14px;padding:14px;color:#f8fafc;box-shadow:0 12px 34px rgba(0,0,0,0.6);';
        document.body.appendChild(pop);
      }
      const clearHl = () => steps.forEach((s) => { const el = $(s.id); if (el) el.style.boxShadow = ''; });
      const renderStep = () => {
        clearHl();
        const st = steps[idx];
        const target = $(st.id);
        if (target) {
          target.style.boxShadow = '0 0 0 3px #facc15, 0 0 18px rgba(250,204,21,0.75)';
          target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        pop.innerHTML = `<div style="font-weight:800;color:#fde68a;margin-bottom:5px;">${st.title} (${idx + 1}/${steps.length})</div>
          <div style="font-size:0.83rem;line-height:1.45;color:#e2e8f0;margin-bottom:10px;">${st.desc}</div>
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <button type="button" id="ubTourEndBtn" class="btn btn-sm">Sair</button>
            <button type="button" id="ubTourNextBtn" class="btn btn-sm btn-primary">${idx + 1 < steps.length ? 'Próximo →' : 'Concluir ✓'}</button>
          </div>`;
        pop.style.display = 'block';
        document.getElementById('ubTourEndBtn').onclick = () => { clearHl(); pop.style.display = 'none'; };
        document.getElementById('ubTourNextBtn').onclick = () => {
          idx += 1;
          if (idx >= steps.length) { clearHl(); pop.style.display = 'none'; showToast('✅ Tour concluído!'); }
          else renderStep();
        };
      };
      renderStep();
    });

    // Extra Bank/Card payment links inside Profile Modal
    $('btnAddExtraCardLink')?.addEventListener('click', () => {
      const wrap = $('profExtraCardLinksWrap');
      if (!wrap) return;
      const row = document.createElement('div');
      row.className = 'form-row';
      row.style.marginBottom = '6px';
      row.innerHTML = `<label class="field">Banco / Operadora<input type="text" class="prof-extra-bank" placeholder="Ex: Stone, PagBank, SumUp"></label>
        <label class="field">Link de Pagamento<input type="url" class="prof-extra-card-url" placeholder="https://..."></label>`;
      wrap.appendChild(row);
    });

    // Duplicate Pix check
    $('profExtraPix')?.addEventListener('blur', () => {
      const mainKey = ($('profPixKey')?.value || '').trim().toLowerCase();
      const extras = ($('profExtraPix')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (mainKey && extras.some((k) => k.toLowerCase() === mainKey)) {
        showToast('Coloque outra chave Pix — esta já está cadastrada como chave principal acima.', true);
      }
    });

    // === v7.1.0: Daily Cash Closing Modal, Partner Edit/Resend Code & Permanent Categorized Audit Logs ===
    let _lastCashCloseData = null;
    async function loadCashCloseSummaryV71(dateStr) {
      const body = $('cashCloseSummaryBody');
      if (!body) return;
      body.innerHTML = '<div class="muted">Calculando fechamento...</div>';
      try {
        const period = $('cashClosePeriod')?.value || 'day';
        const r = await api(`/api/cash/closing-summary?period=${encodeURIComponent(period)}&date=${encodeURIComponent(dateStr)}`);
        const s = r.summary || {};
        _lastCashCloseData = { date: r.date, period: r.period || period, summary: s };
        if (r.auto_config) {
          if ($('chkAutoCashClose')) $('chkAutoCashClose').checked = Boolean(r.auto_config.enabled);
          if ($('autoCashClosePeriod')) $('autoCashClosePeriod').value = r.auto_config.period || 'day';
          if ($('autoCashCloseDay')) $('autoCashCloseDay').value = String(r.auto_config.day_of_month || 1);
          if ($('autoCashCloseStatusTxt')) {
            const pLbl = r.auto_config.period === 'year' ? 'Anual' : (r.auto_config.period === 'month' ? `Mensal (dia ${r.auto_config.day_of_month})` : 'Diário');
            $('autoCashCloseStatusTxt').innerHTML = r.auto_config.enabled
              ? `<strong style="color:#6ee7b7;">✅ Fechamento automático ${pLbl} ligado</strong>`
              : '<strong>Fechamento Automático</strong> (desligado · modo manual)';
          }
        }
        $('unclosedYesterdayBadge')?.classList.toggle('hidden', !s.unclosed_yesterday);
        const m = s.by_method || {};
        const barberHtml = (s.by_barber || []).length
          ? s.by_barber.map((b) => `<div>• ${esc(b.barber_name)}: ${b.count} venda(s) — <strong>${fmtMoney(b.total_cents)}</strong></div>`).join('')
          : '<div class="muted">Nenhuma venda paga registrada nesta data.</div>';
        const fiadoRecHtml = (s.fiado_received_items || []).length
          ? s.fiado_received_items.map((f) => `<div>• ${esc(f.client_name)} (origem ${window.UBMundo.dia(f.origin_date)}): <strong>${fmtMoney(f.amount_cents)}</strong> (${esc(f.method)})</div>`).join('')
          : '<div class="muted">Nenhum recebimento de fiado anterior nesta data.</div>';
        const unfinHtml = (s.unfinalized_items || []).length
          ? s.unfinalized_items.map((u) => `<div>• ${esc(String(u.scheduled_at || '').slice(11, 16))} — ${esc(u.client_label || 'Cliente')} (${esc(u.service_name || 'Serviço')}): ${fmtMoney(u.price_cents || 0)}</div>`).join('')
          : '<div class="muted">Nenhum serviço pendente de finalização nesta data.</div>';
        body.innerHTML = `
          ${s.already_closed ? `<div style="background:rgba(16,185,129,0.16);border:1px solid #10b981;border-radius:10px;padding:8px 10px;margin-bottom:10px;color:#6ee7b7;">✅ <strong>Caixa já fechado</strong> em ${esc(String(s.closed_at || '').slice(0, 16).replace('T', ' '))} por ${esc(s.closed_by || 'Gerente')}.</div>` : ''}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px;">
            <div style="background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.35);border-radius:10px;padding:10px;"><div class="muted" style="font-size:0.74rem;">Total Entradas Pagas</div><strong style="font-size:1.1rem;color:#6ee7b7;">${fmtMoney(s.total_in_cents || 0)}</strong></div>
            <div style="background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);border-radius:10px;padding:10px;"><div class="muted" style="font-size:0.74rem;">Saídas + Comissões</div><strong style="font-size:1.1rem;color:#fca5a5;">${fmtMoney(s.total_out_cents || 0)}</strong></div>
            <div style="background:rgba(250,204,21,0.14);border:1px solid rgba(250,204,21,0.45);border-radius:10px;padding:10px;"><div class="muted" style="font-size:0.74rem;">Saldo Líquido em Caixa</div><strong style="font-size:1.1rem;color:#fde68a;">${fmtMoney(s.net_cash_cents || 0)}</strong></div>
          </div>
          <div style="background:rgba(15,23,42,0.65);border:1px solid rgba(148,163,184,0.25);border-radius:10px;padding:10px;margin-bottom:8px;">
            <strong>Por Forma de Pagamento (contabilizado no caixa):</strong><br>
            Dinheiro: <strong>${fmtMoney(m.dinheiro || 0)}</strong> · Pix: <strong>${fmtMoney(m.pix || 0)}</strong> · Débito: <strong>${fmtMoney(m.cartao_debito || 0)}</strong> · Crédito: <strong>${fmtMoney(m.cartao_credito || 0)}</strong> · Outros: <strong>${fmtMoney(m.outros || 0)}</strong>
          </div>
          <div style="background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.3);border-radius:10px;padding:10px;margin-bottom:8px;">
            <strong>Recebimentos de Fiados Anteriores (separados dos serviços do dia): ${fmtMoney(s.fiado_received_today_cents || 0)}</strong>
            <div style="margin-top:4px;font-size:0.8rem;">${fiadoRecHtml}</div>
          </div>
          <div style="background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.35);border-radius:10px;padding:10px;margin-bottom:8px;">
            <strong>Fiado / A Receber do Dia (NÃO entra no dinheiro em caixa): ${fmtMoney(s.fiado_new_today_cents || 0)}</strong>
          </div>
          <div style="background:rgba(148,163,184,0.08);border:1px solid rgba(148,163,184,0.25);border-radius:10px;padding:10px;margin-bottom:8px;">
            <strong>Serviços Concluídos / Pendentes Ainda Não Finalizados (à parte — não somam no caixa):</strong>
            <div style="margin-top:4px;font-size:0.8rem;">${unfinHtml}</div>
          </div>
          <div style="background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.2);border-radius:10px;padding:10px;">
            <strong>Vendas por Barbeiro:</strong>
            <div style="margin-top:4px;font-size:0.8rem;">${barberHtml}</div>
          </div>`;
      } catch (err) {
        body.innerHTML = `<div style="color:#fca5a5;">${esc(err.message || 'Erro ao carregar fechamento.')}</div>`;
      }
    }
    $('btnOpenCashCloseModal')?.addEventListener('click', () => {
      const todayIso = getTodayLocalIso();
      if ($('cashCloseDate')) $('cashCloseDate').value = todayIso;
      $('cashCloseModal')?.classList.remove('hidden');
      loadCashCloseSummaryV71(todayIso);
    });
    $('btnCloseCashModal')?.addEventListener('click', () => $('cashCloseModal')?.classList.add('hidden'));
    $('cashCloseDate')?.addEventListener('change', () => loadCashCloseSummaryV71($('cashCloseDate').value));
    $('cashClosePeriod')?.addEventListener('change', () => loadCashCloseSummaryV71($('cashCloseDate')?.value || getTodayLocalIso()));
    $('btnSaveAutoCashClose')?.addEventListener('click', async () => {
      try {
        const r = await api('/api/cash/auto-close-config', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: Boolean($('chkAutoCashClose')?.checked),
            period: $('autoCashClosePeriod')?.value || 'day',
            day_of_month: Number($('autoCashCloseDay')?.value || 1)
          })
        });
        showToast(r.message || '✅ Configuração de fechamento automático salva!');
        loadCashCloseSummaryV71($('cashCloseDate')?.value || getTodayLocalIso());
      } catch (err) { showToast(err.message || 'Erro ao salvar configuração.', true); }
    });

    // v7.2.0: Branch View/Edit Mode toggle + Clients Active (3 months) KPI + Free Plan Blurred Insignias
    let _branchEditActive = false;
    $('btnToggleBranchEditMode')?.addEventListener('click', () => {
      _branchEditActive = !_branchEditActive;
      $('branchEditStatusPill')?.classList.toggle('hidden', !_branchEditActive);
      const b = $('btnToggleBranchEditMode');
      if (b) b.textContent = _branchEditActive ? '✏️ Modo Edição Ativo · Voltar p/ Visualização' : '👁 Modo Visualização · Ativar Edição';
      showToast(_branchEditActive ? '🔴 Modo Edição ativado! A filial será notificada sobre alterações.' : '👁 Retornado ao Modo Visualização segura.');
    });

    function updateClientsActive3mKpiV72() {
      const clis = state.clients || [];
      const cutoff = Date.now() - (90 * 24 * 60 * 60 * 1000);
      const sales = state.sales || [];
      const lastVisitByCli = new Map();
      for (const s of sales) {
        if (!s.client_id) continue;
        const ts = Date.parse(String(s.created_at || ''));
        if (Number.isFinite(ts) && ts > (lastVisitByCli.get(s.client_id) || 0)) lastVisitByCli.set(s.client_id, ts);
      }
      let activeCnt = 0;
      for (const c of clis) {
        const lv = lastVisitByCli.get(c.id) || Date.parse(String(c.created_at || '')) || 0;
        if (lv >= cutoff) activeCnt += 1;
      }
      if ($('kpiClientsActive3m')) $('kpiClientsActive3m').textContent = String(activeCnt);
      if ($('kpiClientsOff3mSub')) $('kpiClientsOff3mSub').textContent = `Inativos / Off (+3 meses): ${Math.max(0, clis.length - activeCnt)}`;
    }
    updateClientsActive3mKpiV72();
    const insBox = $('insigniasShowcaseBox');
    if (insBox && state.user && String(state.user.plan || 'free').toLowerCase() === 'free' && !state.license?.trial_active) {
      insBox.classList.add('insignias-free-blur');
      insBox.title = 'Atualize o plano para ver suas insígnias';
    }
    $('btnConfirmCashClose')?.addEventListener('click', async () => {
      if (!_lastCashCloseData) return;
      try {
        const r = await api('/api/cash/close', { method: 'POST', body: JSON.stringify(_lastCashCloseData) });
        showToast(r.message || '✅ Fechamento de caixa salvo!');
        loadCashCloseSummaryV71(_lastCashCloseData.date);
      } catch (err) { showToast(err.message || 'Erro ao salvar fechamento.', true); }
    });
    const printCashCloseV71 = (detailed) => {
      if (!_lastCashCloseData) return;
      const s = _lastCashCloseData.summary || {};
      const m = s.by_method || {};
      const w = window.open('', '_blank', 'width=680,height=800');
      if (!w) return;
      w.document.write(`<html><head><title>Fechamento de Caixa ${_lastCashCloseData.date}</title><style>body{font-family:monospace;padding:18px;font-size:13px}h2{margin:0 0 8px}hr{border:0;border-top:1px dashed #333;margin:10px 0}</style></head><body>
        <h2>FECHAMENTO DE CAIXA (${detailed ? 'DETALHADO' : 'RESUMIDO'})</h2>
        <div>Data: ${window.UBMundo.dia(_lastCashCloseData.date)}</div><hr>
        <div>Dinheiro: ${fmtMoney(m.dinheiro || 0)}</div>
        <div>Pix: ${fmtMoney(m.pix || 0)}</div>
        <div>Debito: ${fmtMoney(m.cartao_debito || 0)}</div>
        <div>Credito: ${fmtMoney(m.cartao_credito || 0)}</div>
        <div>Outros: ${fmtMoney(m.outros || 0)}</div>
        <div>Fiados Anteriores Recebidos: ${fmtMoney(s.fiado_received_today_cents || 0)}</div>
        <div>Total Entradas: ${fmtMoney(s.total_in_cents || 0)}</div>
        <div>Total Saidas + Comissoes: ${fmtMoney(s.total_out_cents || 0)}</div>
        <div><strong>SALDO LIQUIDO EM CAIXA: ${fmtMoney(s.net_cash_cents || 0)}</strong></div><hr>
        <div>Fiados Novos do Dia (a receber): ${fmtMoney(s.fiado_new_today_cents || 0)}</div>
        ${detailed ? `<hr><div><strong>Por Barbeiro:</strong></div>${(s.by_barber || []).map((b) => `<div>- ${esc(b.barber_name)}: ${b.count} venda(s) = ${fmtMoney(b.total_cents)}</div>`).join('')}` : ''}
      </body></html>`);
      w.document.close();
      w.print();
    };
    $('btnPrintCashCloseBrief')?.addEventListener('click', () => printCashCloseV71(false));
    $('btnPrintCashCloseFull')?.addEventListener('click', () => printCashCloseV71(true));

    // Edit Partner & Resend Permanent Code (Email / WhatsApp)
    $('btnCancelEditPartner')?.addEventListener('click', () => $('editPartnerModal')?.classList.add('hidden'));
    $('editPartnerForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pid = $('editPartnerId')?.value;
      if (!pid) return;
      try {
        const r = await api(`/api/partners/${pid}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: $('editPartnerName')?.value.trim(),
            phone: $('editPartnerPhone')?.value.trim(),
            role: $('editPartnerRole')?.value,
            share_pct: Number($('editPartnerShare')?.value || 0),
            permissions: {
              audit_log_view: Boolean($('editPartnerAuditView')?.checked),
              caixa: Boolean($('editPartnerPermCaixa')?.checked),
              caixa_entrada: Boolean($('editPartnerPermCaixa')?.checked),
              caixa_saida: Boolean($('editPartnerPermCaixaSaida')?.checked),
              estoque: Boolean($('editPartnerPermEstoque')?.checked),
              cadastros: Boolean($('editPartnerPermCadastros')?.checked),
              config: Boolean($('editPartnerPermConfig')?.checked),
              clientes_delete: Boolean($('editPartnerPermDelCli')?.checked)
            }
          })
        });
        $('editPartnerModal')?.classList.add('hidden');
        showToast(r.message || '✅ Sócio/Subgerente atualizado!');
        loadPartnersV29();
      } catch (err) { showToast(err.message || 'Erro ao editar.', true); }
    });
    $('btnResendPartnerCodeEmail')?.addEventListener('click', async () => {
      const pid = $('editPartnerId')?.value;
      if (!pid) return;
      try {
        const r = await api(`/api/partners/${pid}/resend-code`, { method: 'POST', body: JSON.stringify({ via_email: true }) });
        showToast(r.email_sent ? `📧 Código permanente ${r.permanent_code} reenviado para o e-mail cadastrado!` : `Código permanente: ${r.permanent_code} (use também o botão WhatsApp).`);
      } catch (err) { showToast(err.message || 'Erro ao reenviar código.', true); }
    });
    $('btnResendPartnerCodeWa')?.addEventListener('click', async () => {
      const pid = $('editPartnerId')?.value;
      if (!pid) return;
      try {
        const r = await api(`/api/partners/${pid}/resend-code`, { method: 'POST', body: JSON.stringify({ via_email: false }) });
        if (r.whatsapp_url) window.open(r.whatsapp_url, '_blank', 'noopener');
        else showToast('Cadastre um número de WhatsApp para enviar por WhatsApp.', true);
      } catch (err) { showToast(err.message || 'Erro ao abrir WhatsApp.', true); }
    });

    // Permanent Non-Deletable Categorized Audit Log + Manager Undo Partner Edit
    async function loadAuditLogsV71(cat = 'all') {
      const box = $('auditLogsListBox');
      if (!box) return;
      try {
        const r = await api(`/api/audit-logs?category=${encodeURIComponent(cat)}`);
        const logs = r.logs || [];
        const isOwner = !state.user?.partner_id;
        box.innerHTML = logs.length
          ? logs.map((l) => `<div class="list-item" style="padding:7px 9px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div>
                <div class="item-title" style="font-size:0.8rem;">${esc(l.action)} <span class="badge">${esc(l.category)}</span></div>
                <div class="item-meta" style="font-size:0.75rem;">${esc(String(l.created_at || '').slice(0, 16).replace('T', ' '))} · <strong>${esc(l.actor || 'Sistema')}</strong> · ${esc(l.details || '')}</div>
              </div>
              ${isOwner && l.prev_snapshot_json ? `<button type="button" class="btn btn-sm" data-undo-audit="${l.id}" title="Reverter esta alteração mantendo o registro permanente">↩ Desfazer</button>` : ''}
            </div>`).join('')
          : '<div class="muted" style="font-size:0.8rem;">Nenhum registro nesta categoria ainda.</div>';
        box.querySelectorAll('[data-undo-audit]').forEach((b) => {
          b.addEventListener('click', async () => {
            const aid = Number(b.getAttribute('data-undo-audit'));
            try {
              const res = await api(`/api/audit-logs/${aid}/undo`, { method: 'POST', body: '{}' });
              showToast(res.message || '↩ Alteração revertida com sucesso!');
              loadPartnersV29();
              loadAuditLogsV71(cat);
            } catch (err) { showToast(err.message || 'Erro ao desfazer alteração.', true); }
          });
        });
      } catch {}
    }

    // Direct Client WhatsApp Message Modal (Aniversário, Cobrança c/ Pix, Outros)
    let _activeMsgClientV74 = null;
    let _activeMsgModeV74 = 'other';
    function fillClientMsgTemplateV74(mode) {
      _activeMsgModeV74 = mode;
      const cli = _activeMsgClientV74;
      if (!cli) return;
      const shopName = state.settings?.shop_name || 'Nossa Barbearia';
      const pixKey = state.settings?.pix_key || '(chave Pix não configurada)';
      const chargeBox = $('clientMsgChargeBox');
      if (chargeBox) chargeBox.classList.toggle('hidden', mode !== 'charge');
      const ta = $('clientMsgText');
      if (!ta) return;
      if (mode === 'birthday') {
        ta.value = `🎂 Feliz Aniversário, ${cli.name}! A equipe da ${shopName} deseja muitas felicidades, saúde e sucesso. Quando quiser comemorar com um visual renovado, estamos te esperando! ✂️✨`;
      } else if (mode === 'charge') {
        const valStr = ($('clientMsgChargeValue')?.value || '').trim() || (cli.pending_cents > 0 ? (cli.pending_cents / 100).toFixed(2).replace('.', ',') : '0,00');
        if ($('clientMsgChargeValue') && !$('clientMsgChargeValue').value && cli.pending_cents > 0) {
          $('clientMsgChargeValue').value = (cli.pending_cents / 100).toFixed(2).replace('.', ',');
        }
        ta.value = `Olá ${cli.name}! Passando para lembrar do valor em aberto na ${shopName}: R$ ${valStr}.\nVocê pode quitar via Pix usando a chave: ${pixKey}\nQualquer dúvida, estamos à disposição!`;
      } else {
        ta.value = `Olá ${cli.name}! Aqui é da ${shopName}. `;
      }
    }
    window.openClientMsgModalV74 = function (cli) {
      _activeMsgClientV74 = cli;
      if ($('clientMsgTargetInfo')) {
        $('clientMsgTargetInfo').textContent = `${cli.name} · ${cli.phone ? formatBrPhone(cli.phone) : 'Sem WhatsApp cadastrado'}`;
      }
      if ($('clientMsgStatus')) $('clientMsgStatus').textContent = '';
      if ($('clientMsgChargeValue')) $('clientMsgChargeValue').value = cli.pending_cents > 0 ? (cli.pending_cents / 100).toFixed(2).replace('.', ',') : '';
      fillClientMsgTemplateV74('other');
      $('clientMsgModal')?.classList.remove('hidden');
    };
    document.querySelectorAll('[data-cmsg-mode]').forEach((b) => {
      b.addEventListener('click', () => fillClientMsgTemplateV74(b.getAttribute('data-cmsg-mode')));
    });
    $('clientMsgChargeValue')?.addEventListener('input', () => {
      if (_activeMsgModeV74 === 'charge') fillClientMsgTemplateV74('charge');
    });
    $('btnCloseClientMsgModal')?.addEventListener('click', () => $('clientMsgModal')?.classList.add('hidden'));
    $('btnSendClientMsgNow')?.addEventListener('click', async () => {
      if (!_activeMsgClientV74) return;
      const msg = ($('clientMsgText')?.value || '').trim();
      if (!msg) return showToast('Digite a mensagem antes de enviar.', true);
      const st = $('clientMsgStatus');
      if (st) st.textContent = 'Enviando mensagem...';
      try {
        const r = await api('/api/clients/send-message', {
          method: 'POST',
          body: JSON.stringify({ client_id: _activeMsgClientV74.id, mode: _activeMsgModeV74, message: msg })
        });
        if (r.direct_sent) {
          if (st) st.textContent = '✅ Mensagem enviada automaticamente em segundo plano via WhatsApp API!';
          showToast('✅ Mensagem entregue automaticamente via WhatsApp API!');
        } else {
          if (st) st.textContent = r.delivery_failed
            ? '⚠️ Falha no envio automático (alerta registrado no sininho 🔔). Abrindo WhatsApp em 1 clique...'
            : '📲 Abrindo WhatsApp em 1 clique com a mensagem pronta (configure a API em Configurações para envio automático).';
          if (r.whatsapp_url) window.open(r.whatsapp_url, '_blank', 'noopener');
          else showToast('Este cliente não possui WhatsApp cadastrado.', true);
        }
      } catch (err) {
        if (st) st.textContent = err.message || 'Erro ao enviar.';
        showToast(err.message || 'Erro ao enviar mensagem.', true);
      }
    });
    document.querySelectorAll('[data-audit-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-audit-cat]').forEach((x) => x.classList.remove('btn-primary'));
        b.classList.add('btn-primary');
        loadAuditLogsV71(b.getAttribute('data-audit-cat'));
      });
    });
    if (state.user) {
      loadAuditLogsV71('all');
      api(`/api/cash/closing-summary?date=${encodeURIComponent(getTodayLocalIso())}`)
        .then((r) => { if (r?.summary?.unclosed_yesterday) $('unclosedYesterdayBadge')?.classList.remove('hidden'); })
        .catch(() => {});
    }

    function initUnifiedCadastrosV76() {
      let currentFilter = 'all';
      const applyFilter = (mode) => {
        currentFilter = mode || 'all';
        const eqPanel = $('panel-equipe');
        const stPanel = $('panel-estoque');
        const blkCard = $('cadastrosBlocksCard');
        const grid = $('cadastrosBarbersServicesGrid');
        const cards = grid ? Array.from(grid.children) : [];
        const isCadastrosOpen = eqPanel && !eqPanel.classList.contains('hidden');
        if (!isCadastrosOpen) return;
        if (cards[0]) cards[0].classList.toggle('hidden', currentFilter !== 'all' && currentFilter !== 'barbers');
        if (cards[1]) cards[1].classList.toggle('hidden', currentFilter !== 'all' && currentFilter !== 'services');
        if (stPanel) stPanel.classList.toggle('hidden', currentFilter !== 'all' && currentFilter !== 'products');
        if (blkCard) blkCard.classList.toggle('hidden', currentFilter !== 'all' && currentFilter !== 'blocks');
        document.querySelectorAll('[data-cad-filter]').forEach((b) => {
          b.classList.toggle('btn-primary', b.getAttribute('data-cad-filter') === currentFilter);
        });
      };

      const renderQuotas = () => {
        const bar = $('cadastrosQuotaBar');
        if (!bar) return;
        const plan = String(state?.license?.effective_plan || state?.license?.plan || 'free').toLowerCase();
        const isFree = plan === 'free';
        const isEss = plan === 'essential' || plan === 'starter';
        const maxBarbers = isFree ? 1 : (isEss ? 3 : 999);
        const maxServices = isFree ? 6 : (isEss ? 25 : 999);
        const maxProducts = isFree ? 5 : (isEss ? 40 : 999);
        const bCnt = Array.isArray(state?.barbers) ? state.barbers.length : 0;
        const sCnt = Array.isArray(state?.services) ? state.services.length : 0;
        const pCnt = Array.isArray(state?.products) ? state.products.length : 0;

        const mkPill = (label, cur, lim) => {
          const hit = lim < 999 && cur >= lim;
          const limTxt = lim >= 999 ? '∞' : String(lim);
          const cls = hit ? 'background:rgba(239,68,68,0.16);border:1px solid #ef4444;color:#fca5a5;' : 'background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.4);color:#a7f3d0;';
          const tag = hit ? ' 🔒 Limite atingido' : '';
          return `<span style="padding:4px 10px;border-radius:999px;font-size:0.78rem;font-weight:700;${cls}">${label}: ${cur}/${limTxt}${tag}</span>`;
        };
        const anyHit = (maxBarbers < 999 && bCnt >= maxBarbers) || (maxServices < 999 && sCnt >= maxServices) || (maxProducts < 999 && pCnt >= maxProducts);
        bar.innerHTML =
          mkPill('✂ Barbeiros', bCnt, maxBarbers) +
          mkPill('💈 Serviços', sCnt, maxServices) +
          mkPill('📦 Produtos', pCnt, maxProducts) +
          (anyHit ? `<button type="button" id="btnCadastrosUpgrade" class="btn btn-sm btn-primary" style="margin-left:auto;">⚡ Limite atingido · Ver Planos</button>` : '');
        $('btnCadastrosUpgrade')?.addEventListener('click', () => {
          document.querySelector('.tabs .tab-btn[data-tab="config"]')?.click();
        });
      };

      document.querySelectorAll('[data-cad-filter]').forEach((b) => {
        b.addEventListener('click', () => applyFilter(b.getAttribute('data-cad-filter')));
      });
      $('gestaoOpenClientes')?.addEventListener('click', () => {
        $('gestaoPopoverMenu')?.classList.add('hidden');
        document.querySelector('.tabs .tab-btn[data-tab="clientes"]')?.click();
      });
      document.querySelectorAll('.tabs .tab-btn[data-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = btn.getAttribute('data-tab');
          if (t === 'equipe') {
            setTimeout(() => { applyFilter(currentFilter); renderQuotas(); }, 20);
          }
        });
      });
      setInterval(renderQuotas, 8000);
      setTimeout(renderQuotas, 1200);
    }
    initUnifiedCadastrosV76();

    const checkHealthUpdateV75 = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch('/health', { cache: 'no-store' });
        if (!r.ok) return;
        const h = await r.json();
        const verChanged = Boolean(_knownServerVer && h?.version && h.version !== _knownServerVer);
        const hashChanged = Boolean(_knownAssetsHash && h?.assets_hash && h.assets_hash !== _knownAssetsHash);
        if (verChanged || hashChanged) {
          triggerSilentZeroF5UpdateV327();
        }
      } catch {}
    };
    setInterval(checkHealthUpdateV75, 30000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkHealthUpdateV75();
    });
  }

  bootV21();
})();
