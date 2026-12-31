'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmtMoney = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = String(msg);
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    return data;
  }

  const urlParams = new URLSearchParams(window.location.search);
  const qrToken = urlParams.get('token') || '';
  if (qrToken) {
    $('bCodeInput').value = 'QR-CODE-DETECTADO';
    $('bCodeInput').disabled = true;
  }

  let pollTimer = null;
  let countdownTimer = null;
  let lastPortalData = null;

  $('payoutType').addEventListener('change', () => {
    $('partialValWrap').classList.toggle('hidden', $('payoutType').value !== 'parcial');
  });

  function printBarberStatementIframeV3211(docTitle, shopName, logoUrl, innerHtml) {
    const safeShop = esc(shopName || 'Barbearia');
    const customLogo = (logoUrl && !String(logoUrl).includes('icon-192.png')) ? esc(logoUrl) : '';
    const nowBr = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    const oldFrame = document.getElementById('ubBarberPrintFrame');
    if (oldFrame) oldFrame.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'ubBarberPrintFrame';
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

  function openBarberPrintModalV3211() {
    if (!lastPortalData) return showToast('Aguarde carregar seus dados primeiro.');
    const modal = $('barberPrintModal');
    const body = $('barberPrintModalBody');
    if (!modal || !body) return;
    const b = lastPortalData.barber;
    const allSales = lastPortalData.sales_history || [];
    const allPayouts = lastPortalData.payouts || [];
    const nowD = new Date();
    const curY = nowD.getFullYear();
    const curM = nowD.getMonth() + 1;
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayIso = `${curY}-${pad2(curM)}-${pad2(nowD.getDate())}`;
    const firstMonthIso = `${curY}-${pad2(curM)}-01`;
    const mShort = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const yearsSet = new Set([curY]);
    allSales.forEach((s) => { const y = Number(String(s.created_at || '').slice(0, 4)); if (y >= 2020) yearsSet.add(y); });
    allPayouts.forEach((p) => { const y = Number(String(p.paid_at || '').slice(0, 4)); if (y >= 2020) yearsSet.add(y); });
    const years = Array.from(yearsSet).sort((a, c) => c - a);

    let mode = 'months'; // 'full' | 'year' | 'months' | 'range'
    let selYear = curY;
    let selMonths = new Set([curM]);
    let fromDate = firstMonthIso;
    let toDate = todayIso;

    function filterByPeriod(arr, dateKey) {
      if (mode === 'full') return arr;
      if (mode === 'year') return arr.filter((x) => String(x[dateKey] || '').startsWith(`${selYear}-`));
      if (mode === 'months') {
        if (!selMonths.size) return [];
        return arr.filter((x) => {
          const ds = String(x[dateKey] || '');
          if (!ds.startsWith(`${selYear}-`)) return false;
          const mm = Number(ds.slice(5, 7));
          return selMonths.has(mm);
        });
      }
      if (mode === 'range') {
        return arr.filter((x) => {
          const d = String(x[dateKey] || '').slice(0, 10);
          return (!fromDate || d >= fromDate) && (!toDate || d <= toDate);
        });
      }
      return arr;
    }

    function renderModal() {
      const fSales = filterByPeriod(allSales, 'created_at');
      const fPayouts = filterByPeriod(allPayouts, 'paid_at');
      const earned = mode === 'full' ? Number(lastPortalData.balances?.commission_earned_cents || 0) : fSales.reduce((a, s) => a + Number(s.commission_cents || 0), 0);
      const paid = mode === 'full' ? Number(lastPortalData.balances?.commission_paid_cents || 0) : fPayouts.reduce((a, p) => a + Number(p.amount_cents || 0), 0);
      const bal = mode === 'full' ? Number(lastPortalData.balances?.commission_balance_cents || 0) : Math.max(0, earned - paid);

      let periodLabel = 'Extrato Completo (Todo o Histórico)';
      if (mode === 'year') periodLabel = `Ano Completo — ${selYear}`;
      else if (mode === 'months') {
        const sortedM = Array.from(selMonths).sort((a, c) => a - c).map((m) => mShort[m - 1]);
        periodLabel = sortedM.length ? `Meses: ${sortedM.join(', ')} / ${selYear}` : `Nenhum mês selecionado (${selYear})`;
      } else if (mode === 'range') {
        const br = (d) => d && d.length === 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—';
        periodLabel = `Período: ${br(fromDate)} até ${br(toDate)}`;
      }

      const printInnerHtml = `
        <p class="muted" style="margin:0 0 10px;">Período: <strong>${esc(periodLabel)}</strong> · Barbeiro: <strong>[${esc(b.barber_code)}] ${esc(b.name)}</strong> · Comissão: ${b.commission_pct}%</p>
        <div class="list" style="margin-bottom:10px;">
          <div class="list-item"><strong>Comissões no Período</strong><span>${fmtMoney(earned)}</span></div>
          <div class="list-item"><strong>Total Pago (Comprovado)</strong><span>${fmtMoney(paid)}</span></div>
          <div class="list-item"><strong>Saldo do Período</strong><strong>${fmtMoney(bal)}</strong></div>
        </div>
        <h4>Comprovantes Pagos (${fPayouts.length})</h4>
        <div class="list" style="margin-bottom:10px;">${fPayouts.length ? fPayouts.map((p) => `<div class="list-item"><span>${esc(String(p.paid_at || '').slice(0, 16).replace('T', ' '))} · ${esc(String(p.payout_type || '').toUpperCase())} · ${esc(p.receipt_hash || '')}</span><strong>${fmtMoney(p.amount_cents)}</strong></div>`).join('') : '<div class="muted">Nenhum comprovante neste período.</div>'}</div>
        <h4>Atendimentos &amp; Comissões (${fSales.length})</h4>
        <div class="list">${fSales.length ? fSales.map((s) => `<div class="list-item"><span>#${s.id} · ${esc(String(s.created_at || '').slice(0, 16).replace('T', ' '))} · ${esc(s.client_label)}</span><strong>Comissão ${fmtMoney(s.commission_cents)}</strong></div>`).join('') : '<div class="muted">Nenhum atendimento neste período.</div>'}</div>`;

      body.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
          <button type="button" class="btn btn-sm ${mode === 'months' ? 'btn-primary' : ''}" data-bp-mode="months">🗓️ Escolher Meses</button>
          <button type="button" class="btn btn-sm ${mode === 'range' ? 'btn-primary' : ''}" data-bp-mode="range">📆 De Dia X até Dia Y</button>
          <button type="button" class="btn btn-sm ${mode === 'year' ? 'btn-primary' : ''}" data-bp-mode="year">📅 Ano Todo</button>
          <button type="button" class="btn btn-sm ${mode === 'full' ? 'btn-primary' : ''}" data-bp-mode="full">📄 Completo</button>
        </div>
        ${(mode === 'months' || mode === 'year') ? `
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px;">
            <label style="font-size:0.82rem;">Ano:
              <select id="bpYearSel" style="width:auto;margin-left:4px;">${years.map((y) => `<option value="${y}" ${y === selYear ? 'selected' : ''}>${y}</option>`).join('')}</select>
            </label>
            ${mode === 'months' ? `
              <button type="button" class="btn btn-sm" id="bpQuick3m">Últimos 3 meses</button>
              <button type="button" class="btn btn-sm" id="bpQuick6m">Últimos 6 meses</button>
              <button type="button" class="btn btn-sm" id="bpQuickAllM">Todos (12)</button>
            ` : ''}
          </div>` : ''}
        ${mode === 'months' ? `
          <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-bottom:12px;">
            ${mShort.map((lbl, idx) => {
              const mn = idx + 1;
              const on = selMonths.has(mn);
              return `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : ''}" data-bp-month="${mn}" style="padding:5px 4px;">${lbl}</button>`;
            }).join('')}
          </div>` : ''}
        ${mode === 'range' ? `
          <div class="form-row" style="margin-bottom:12px;">
            <label class="field">Data Inicial
              <input id="bpFromDate" type="date" value="${esc(fromDate)}">
            </label>
            <label class="field">Data Final
              <input id="bpToDate" type="date" value="${esc(toDate)}">
            </label>
          </div>` : ''}
        <div class="list" style="margin-bottom:12px;">
          <div class="list-item"><strong>Período Selecionado</strong><span>${esc(periodLabel)}</span></div>
          <div class="list-item"><strong>Atendimentos / Comprovantes</strong><span>${fSales.length} atend. · ${fPayouts.length} recibos</span></div>
          <div class="list-item"><strong>Comissões · Pago · Saldo</strong><strong style="color:var(--gold);">${fmtMoney(earned)} · ${fmtMoney(paid)} · ${fmtMoney(bal)}</strong></div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" id="btnDoBarberPrint" class="btn btn-primary" style="flex:1;">🖨 Imprimir Extrato Selecionado</button>
          <button type="button" id="btnCancelBarberPrint" class="btn">Fechar</button>
        </div>`;

      body.querySelectorAll('[data-bp-mode]').forEach((btn) => btn.addEventListener('click', () => { mode = btn.dataset.bpMode; renderModal(); }));
      $('bpYearSel')?.addEventListener('change', (ev) => { selYear = Number(ev.target.value); renderModal(); });
      body.querySelectorAll('[data-bp-month]').forEach((btn) => btn.addEventListener('click', () => {
        const mn = Number(btn.dataset.bpMonth);
        if (selMonths.has(mn)) selMonths.delete(mn); else selMonths.add(mn);
        renderModal();
      }));
      $('bpQuick3m')?.addEventListener('click', () => {
        selMonths = new Set();
        for (let k = 0; k < 3; k++) { const m = curM - k; if (m >= 1) selMonths.add(m); }
        selYear = curY; renderModal();
      });
      $('bpQuick6m')?.addEventListener('click', () => {
        selMonths = new Set();
        for (let k = 0; k < 6; k++) { const m = curM - k; if (m >= 1) selMonths.add(m); }
        selYear = curY; renderModal();
      });
      $('bpQuickAllM')?.addEventListener('click', () => {
        selMonths = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]); renderModal();
      });
      $('bpFromDate')?.addEventListener('change', (ev) => { fromDate = ev.target.value; renderModal(); });
      $('bpToDate')?.addEventListener('change', (ev) => { toDate = ev.target.value; renderModal(); });
      $('btnCancelBarberPrint')?.addEventListener('click', () => modal.classList.add('hidden'));
      $('btnDoBarberPrint')?.addEventListener('click', () => {
        if (mode === 'months' && !selMonths.size) return showToast('Selecione ao menos 1 mês para imprimir.');
        printBarberStatementIframeV3211(`Extrato de Comissões — [${b.barber_code}] ${b.name}`, lastPortalData.shop?.name, lastPortalData.shop?.logo_data_url, printInnerHtml);
      });
    }
    renderModal();
    modal.classList.remove('hidden');
  }

  $('btnPrintStmt').addEventListener('click', openBarberPrintModalV3211);
  $('btnCloseBarberPrint')?.addEventListener('click', () => $('barberPrintModal')?.classList.add('hidden'));

  const SVG_EYE_OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const SVG_EYE_CLOSED = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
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

  $('btnOpenBarberRecover')?.addEventListener('click', () => {
    $('barberLoginForm')?.classList.add('hidden');
    $('barberRecoverForm')?.classList.remove('hidden');
  });
  $('btnBackBarberLogin')?.addEventListener('click', () => {
    $('barberRecoverForm')?.classList.add('hidden');
    $('barberLoginForm')?.classList.remove('hidden');
  });
  $('btnSendBarberRecCode')?.addEventListener('click', async () => {
    const email = ($('bRecEmail')?.value || '').trim();
    if (!email || !email.includes('@')) return showToast('Informe seu e-mail cadastrado.');
    try {
      const r = await api('/api/barber/recover/request', { method: 'POST', body: JSON.stringify({ email }) });
      $('bRecStep2')?.classList.remove('hidden');
      if ($('bRecMsg')) {
        $('bRecMsg').textContent = r.message + (r.local_preview_code ? ` (Código local de teste: ${r.local_preview_code})` : '');
      }
      showToast('Código de recuperação gerado!');
    } catch (err) { showToast(err.message); }
  });
  $('barberRecoverForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/barber/recover/confirm', {
        method: 'POST',
        body: JSON.stringify({
          email: ($('bRecEmail')?.value || '').trim(),
          code: ($('bRecCode')?.value || '').trim(),
          new_pin: $('bRecNewPin')?.value || ''
        })
      });
      showToast(r.message || 'Senha redefinida! Entre com sua nova senha.');
      if ($('bCodeInput') && !$('bCodeInput').disabled) $('bCodeInput').value = ($('bRecEmail')?.value || '').trim();
      $('barberRecoverForm')?.reset();
      $('bRecStep2')?.classList.add('hidden');
      $('barberRecoverForm')?.classList.add('hidden');
      $('barberLoginForm')?.classList.remove('hidden');
    } catch (err) { showToast(err.message); }
  });

  $('barberLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = qrToken
        ? { token: qrToken, pin: $('bPinInput').value }
        : { identifier: $('bCodeInput').value.trim(), barber_code: $('bCodeInput').value.trim(), pin: $('bPinInput').value };
      await api('/api/barber/login', { method: 'POST', body: JSON.stringify(payload) });
      $('bPinInput').value = '';
      await loadPortal();
      showToast('Acesso ao Portal do Barbeiro liberado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnBarberLogout').addEventListener('click', async () => {
    await api('/api/barber/logout', { method: 'POST' }).catch(() => {});
    clearInterval(pollTimer);
    $('barberAppView').classList.add('hidden');
    $('btnBarberLogout').classList.add('hidden');
    $('btnPrintStmt').classList.add('hidden');
    $('barberLoginView').classList.remove('hidden');
  });

  $('payoutTicketForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payout_type = $('payoutType').value;
      const amount_cents = payout_type === 'parcial' ? Math.round(Number($('payoutPartialAmt').value || 0) * 100) : 0;
      const res = await api('/api/barber/payout-ticket', {
        method: 'POST',
        body: JSON.stringify({ payout_type, amount_cents, pin: $('payoutPin').value })
      });
      $('payoutPin').value = '';
      const t = res.ticket;
      $('ticketTypeBadge').textContent = t.payout_type === 'parcial' ? 'PAGAMENTO PARCIAL' : 'PAGAMENTO TOTAL';
      $('ticketAmountHero').textContent = fmtMoney(t.amount_cents);
      $('ticketQrHolder').innerHTML = t.qr_svg;
      $('ticketCodeText').textContent = t.ticket_code;
      $('ticketWaShare').href = t.whatsapp_share_url;
      $('ticketResultBox').classList.remove('hidden');

      clearInterval(countdownTimer);
      const tick = () => {
        const rem = Math.max(0, Math.floor((t.expires_at - Date.now()) / 1000));
        const mm = String(Math.floor(rem / 60)).padStart(2, '0');
        const ss = String(rem % 60).padStart(2, '0');
        $('ticketCountdown').textContent = rem > 0 ? `Expira em ${mm}:${ss}` : 'EXPIRADO — gere novo QR';
        if (rem <= 0) clearInterval(countdownTimer);
      };
      tick();
      countdownTimer = setInterval(tick, 1000);
      showToast('QR Code de baixa gerado (válido por 3 minutos)!');
    } catch (err) {
      showToast(err.message);
    }
  });

  async function loadPortal() {
    try {
      const data = await api('/api/barber/me');
      if (!data.authenticated) {
        $('barberLoginView').classList.remove('hidden');
        $('barberAppView').classList.add('hidden');
        return;
      }
      lastPortalData = data;
      if (data.shop && data.shop.theme) document.body.setAttribute('data-theme', data.shop.theme);
      // Apply EXACT same barbershop title style/font/color as main panel + show Barber's FULL name cleanly
      const shopTitleEl = $('portalShopName');
      if (shopTitleEl) {
        shopTitleEl.textContent = data.shop.name || 'Minha Barbearia';
        try {
          const prefs = JSON.parse(localStorage.getItem('ub_shop_style_prefs') || '{}');
          if (prefs.font) shopTitleEl.style.fontFamily = prefs.font;
          if (prefs.size) shopTitleEl.style.fontSize = prefs.size;
          const solidCol = localStorage.getItem('ub_custom_solid_color');
          if (solidCol) {
            shopTitleEl.style.background = 'none';
            shopTitleEl.style.color = solidCol;
          }
        } catch {}
      }
      $('portalBarberSub').textContent = `Barbeiro: ${data.barber.name} · Código: ${data.barber.barber_code} · Comissão: ${data.barber.commission_pct}%${data.revoked_readonly ? ' · MODO CONSULTA (REVOGADO)' : ''}`;
      const revBanner = $('barberRevokedBanner');
      const revMsg = $('barberRevokedMsg');
      if (revBanner && revMsg) {
        if (data.revoked_readonly) {
          const revDateBr = data.revoked_at ? String(data.revoked_at).slice(0, 10).split('-').reverse().join('/') : '—';
          const expDateBr = data.archive_expires_at ? String(data.archive_expires_at).slice(0, 10).split('-').reverse().join('/') : '—';
          revMsg.textContent = `Seu acesso ativo à barbearia foi revogado em ${revDateBr}. Você pode consultar e imprimir seu histórico completo até essa data. Caso não seja restaurado pelo gerente, o acesso será encerrado definitivamente em ${expDateBr} (1 ano). Imprima seus comprovantes se precisar.`;
          revBanner.classList.remove('hidden');
        } else {
          revBanner.classList.add('hidden');
        }
      }
      if ($('barberPayoutCard')) {
        $('barberPayoutCard').classList.toggle('hidden', Boolean(data.revoked_readonly));
      }
      if (data.shop.logo_data_url) {
        $('shopLogoImg').src = data.shop.logo_data_url;
        $('shopLogoImg').classList.remove('hidden');
      }

      $('bKpiBalance').textContent = fmtMoney(data.balances.commission_balance_cents);
      $('bKpiCommPct').textContent = `Comissão fixa: ${data.barber.commission_pct}%`;
      $('bKpiEarned').textContent = fmtMoney(data.balances.commission_earned_cents);
      $('bKpiSalesCount').textContent = `${data.balances.sales_count} atendimentos`;
      $('bKpiPaid').textContent = fmtMoney(data.balances.commission_paid_cents);
      $('bKpiToday').textContent = data.sales_today.length;

      $('bPayoutsList').innerHTML = data.payouts.length
        ? data.payouts
            .map(
              (p) => `
              <div class="list-item">
                <div class="item-main">
                  <div class="item-title">Baixa ${esc(p.payout_type.toUpperCase())} · ${fmtMoney(p.amount_cents)}</div>
                  <div class="item-meta">${esc(p.paid_at.slice(0, 16).replace('T', ' '))} · ${esc(p.payment_method.toUpperCase())} · Selo: <span class="mono">${esc(p.receipt_hash)}</span></div>
                </div>
                <span class="badge badge-ok">CONFIRMADO</span>
              </div>`
            )
            .join('')
        : '<div class="muted">Nenhum pagamento de comissão registrado ainda.</div>';

      // Render Read-Only Live Barber Agenda (Upcoming, Available Slots Today & Done — ZERO debt/fiado info, ZERO edit controls)
      const upEl = $('bUpcomingAppts');
      if (upEl) {
        const up = [...(data.appointments_upcoming || [])].sort(
          (a, b) => String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')) || (Number(a.id) - Number(b.id))
        );
        // Barber 15 / 10 / 5 min non-blocking alert (10 seconds auto-dismiss)
        window._barberAlerted = window._barberAlerted || new Set();
        const nowB = Date.now();
        for (const a of up) {
          if (!a || a.status === 'cancelado' || a.status === 'concluido') continue;
          const tMs = Date.parse(String(a.scheduled_at || '').replace(' ', 'T'));
          if (!Number.isFinite(tMs)) continue;
          const diffMin = Math.round((tMs - nowB) / 60000);
          for (const m of [15, 10, 5]) {
            if (diffMin <= m && diffMin >= m - 1) {
              const k = `${a.id}:${m}`;
              if (!window._barberAlerted.has(k)) {
                window._barberAlerted.add(k);
                let bAlert = document.getElementById('barberNextClientAlert');
                if (!bAlert) {
                  bAlert = document.createElement('div');
                  bAlert.id = 'barberNextClientAlert';
                  bAlert.style.cssText = 'position:fixed;top:14px;right:14px;z-index:9500;max-width:360px;background:rgba(6,95,70,0.96);border:1.5px solid #34d399;color:#fff;border-radius:12px;padding:10px 14px;font-size:0.84rem;font-weight:700;box-shadow:0 10px 26px rgba(0,0,0,0.45);';
                  document.body.appendChild(bAlert);
                }
                const hm = String(a.scheduled_at || '').slice(11, 16);
                bAlert.textContent = `⏰ Falta ${m} minutos para o atendimento do seu cliente: ${a.client_label || a.client_name || 'Cliente'} (${a.service_name || 'Atendimento'}) às ${hm}`;
                bAlert.style.display = 'block';
                clearTimeout(window._barberAlertTimer);
                window._barberAlertTimer = setTimeout(() => { bAlert.style.display = 'none'; }, 10000);
              }
            }
          }
        }
        upEl.innerHTML = up.length
          ? up.map((a) => {
              const isExec = String(a.status || '').toLowerCase() === 'em_execucao';
              const isExcl = Number(a.is_exclusive) === 1;
              const badgeHtml = isExec
                ? `<span class="badge" style="background:rgba(245,158,11,0.22);color:#fde68a;border:1px solid rgba(251,191,36,0.5);">${isExcl ? '★ Exclusivo · Em Execução' : '⚡ Em Execução'}</span>`
                : '<span class="badge" style="background:rgba(56,189,248,0.16);color:#7dd3fc;">Agendado</span>';
              return `
              <div class="list-item">
                <div class="item-main">
                  <div class="item-title">⏰ ${esc(String(a.scheduled_at || '').replace('T', ' às ').slice(0, 19))} · ${esc(a.client_label)}</div>
                  <div class="item-meta">${esc(a.service_name || 'Serviço agendado')} · ${a.duration_min || 30} min</div>
                </div>
                ${badgeHtml}
              </div>`;
            }).join('')
          : '<div class="muted" style="font-size:0.8rem;">Nenhum cliente agendado nos próximos horários.</div>';
      }
      const slEl = $('bAvailableSlots');
      if (slEl) {
        const slots = data.available_slots_today || [];
        slEl.innerHTML = slots.length
          ? slots.map((s) => `<span style="font-size:0.74rem;font-weight:700;padding:4px 9px;border-radius:8px;background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.35);color:#a7f3d0;">${esc(s)}</span>`).join('')
          : '<div class="muted" style="font-size:0.78rem;">Agenda de hoje preenchida.</div>';
      }
      const dnEl = $('bDoneAppts');
      if (dnEl) {
        const dn = data.appointments_done || [];
        dnEl.innerHTML = dn.length
          ? dn.map((a) => `<div class="list-item" style="padding:6px 8px;opacity:0.85;"><div class="item-main"><div class="item-title" style="font-size:0.78rem;">✓ ${esc(a.client_label)} · ${esc(a.service_name || 'Atendimento')}</div><div class="item-meta" style="font-size:0.7rem;">${esc(String(a.scheduled_at || '').replace('T', ' às ').slice(0, 19))}</div></div></div>`).join('')
          : '<div class="muted" style="font-size:0.76rem;">Nenhum atendimento finalizado ainda.</div>';
      }

      $('bSalesList').innerHTML = data.sales_history.length
        ? data.sales_history
            .map(
              (s) => `
              <div class="list-item">
                <div class="item-main">
                  <div class="item-title">#${s.id} · ${esc(s.client_label)}${s.client_code ? ` <small class="muted">(${esc(s.client_code)})</small>` : ''} · Total ${fmtMoney(s.total_cents)}</div>
                  <div class="item-meta">${esc(s.created_at.slice(0, 16).replace('T', ' '))} · ${esc(s.payment_status.toUpperCase())} (${esc(s.payment_method.toUpperCase())})</div>
                </div>
                <span class="badge badge-gold">Sua Comissão: ${fmtMoney(s.commission_cents)}</span>
              </div>`
            )
            .join('')
        : '<div class="muted">Nenhuma venda lançada no seu código ainda.</div>';

      $('barberLoginView').classList.add('hidden');
      $('barberAppView').classList.remove('hidden');
      $('btnBarberLogout').classList.remove('hidden');
      $('btnPrintStmt').classList.remove('hidden');

      clearInterval(pollTimer);
      pollTimer = setInterval(() => { if (!document.hidden) loadPortal().catch(() => {}); }, 20000);
    } catch {
      $('barberLoginView').classList.remove('hidden');
      $('barberAppView').classList.add('hidden');
    }
  }

  async function loadBarberPlansShowcaseV3212() {
    const grid = $('barberPlansGrid');
    if (!grid) return;
    const isTwa = location.search.includes('twa=1') || (document.referrer && document.referrer.startsWith('android-app://')) || localStorage.getItem('ub_twa_mode') === '1';
    if (isTwa) { $('barberPlansPromoCard')?.classList.add('hidden'); return; }
    try {
      const r = await api('/api/plans');
      const plans = r.plans || [];
      if (!plans.length) return;
      const shortTitles = { free: 'Free', plus: 'Plus', pro: 'Pro', master: 'Master', enterprise: 'Enterprise' };
      const crownGoldSvg = `<svg class="ub6-crown-svg" viewBox="0 0 64 46" fill="none" aria-hidden="true"><defs><linearGradient id="bcg1" x1="0" y1="0" x2="64" y2="46" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a"/><stop offset="45%" stop-color="#e5b343"/><stop offset="100%" stop-color="#926213"/></linearGradient></defs><path d="M6 38L2 12L19 23L32 4L45 23L62 12L58 38H6Z" fill="url(#bcg1)" stroke="#fef9c3" stroke-width="2" stroke-linejoin="round"/><rect x="7" y="39" width="50" height="5" rx="2.5" fill="url(#bcg1)" stroke="#fef9c3" stroke-width="1.2"/></svg>`;
      const crownGreenSvg = `<svg class="ub6-crown-svg" viewBox="0 0 64 46" fill="none" aria-hidden="true"><defs><linearGradient id="bcg2" x1="0" y1="0" x2="64" y2="46" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#d9f99d"/><stop offset="45%" stop-color="#84cc16"/><stop offset="100%" stop-color="#15803d"/></linearGradient></defs><path d="M6 38L2 12L19 23L32 4L45 23L62 12L58 38H6Z" fill="url(#bcg2)" stroke="#ecfccb" stroke-width="2" stroke-linejoin="round"/><rect x="7" y="39" width="50" height="5" rx="2.5" fill="url(#bcg2)" stroke="#ecfccb" stroke-width="1.2"/></svg>`;
      const tierVisual = {
        free: { cls: 'ub6-tier-free', crown: '', cta: 'Começar Grátis' },
        plus: { cls: 'ub6-tier-plus', crown: '', cta: 'Assinar Plus' },
        pro: { cls: 'ub6-tier-pro', crown: '', cta: 'Assinar Pro' },
        master: { cls: 'ub6-tier-master', crown: crownGoldSvg, cta: 'Assinar Master' },
        enterprise: { cls: 'ub6-tier-enterprise', crown: crownGreenSvg, cta: 'Assinar Enterprise' }
      };
      const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
      grid.className = 'ub6-plans-grid';
      grid.innerHTML = plans.map((p) => {
        const isFree = p.id === 'free' || p.price_cents === 0;
        const vis = tierVisual[p.id] || { cls: 'ub6-tier-plus', crown: '', cta: 'Assinar' };
        const topPerks = (p.features || []).slice(0, 3);
        const extraCount = Math.max(0, (p.features || []).length - 3);
        const targetHref = isFree && isMobile
          ? 'https://play.google.com/store/apps/details?id=br.com.nexus.ultrabarber.twa'
          : `/?signup=1&plan=${encodeURIComponent(p.id || 'pro')}`;
        return `
          <div class="ub6-card ${vis.cls}" data-barber-flip="1" data-plan-id="${esc(p.id)}">
            ${p.id === 'enterprise' ? `<div class="ub6-emerald-flames" aria-hidden="true"><span></span><span></span><span></span></div>` : ''}
            ${vis.crown ? `<div class="ub6-crown-holder">${vis.crown}</div>` : ''}
            <div class="ub6-inner ub5-front">
              <button type="button" class="ub6-flip-corner" title="Ver detalhes">⇄</button>
              <div class="ub6-brand-eyebrow">UltraBarber</div>
              <div class="ub6-plan-title">${shortTitles[p.id] || esc(p.name)}</div>
              <div class="ub6-price-area">
                ${p.original_price_cents > p.price_cents ? `<div class="ub6-old-price">De ${fmtMoney(p.original_price_cents)}</div>` : `<div class="ub6-old-price">15 dias grátis</div>`}
                <div class="ub6-price-gold">${isFree ? 'R$ 0' : fmtMoney(p.price_cents)}<span>${isFree ? '' : '/mês'}</span></div>
              </div>
              <div class="ub6-stat-pill">⚡ ${esc(p.badge || 'Acesso completo')}</div>
              <div class="ub6-sep"></div>
              <ul class="ub6-perks">
                ${topPerks.map((f) => `<li><span class="ub6-gold-chk">✓</span><span>${esc(f)}</span></li>`).join('')}
              </ul>
              <div class="ub6-cta-wrap">
                <a href="${targetHref}" ${isFree && isMobile ? 'target="_blank" rel="noopener"' : ''} class="ub6-pill-btn ${isFree ? 'ub6-btn-free' : 'ub6-btn-gold-outline'} v34-buy-btn" style="text-decoration:none;">${vis.cta}</a>
              </div>
            </div>
            <div class="ub6-inner ub5-back">
              <div class="ub6-back-top">
                <span class="ub6-back-title">${shortTitles[p.id] || esc(p.name)} — Completo</span>
                <button type="button" class="ub6-flip-corner" style="position:static;" title="Voltar">✕</button>
              </div>
              <div class="ub6-sep"></div>
              <ul class="ub6-perks">
                ${(p.features || []).map((f) => `<li><span class="ub6-gold-chk">✓</span><span>${esc(f)}</span></li>`).join('')}
              </ul>
              <div class="ub6-cta-wrap">
                <a href="${targetHref}" ${isFree && isMobile ? 'target="_blank" rel="noopener"' : ''} class="ub6-pill-btn ${isFree ? 'ub6-btn-free' : 'ub6-btn-gold-outline'} v34-buy-btn" style="text-decoration:none;">${vis.cta}</a>
              </div>
            </div>
          </div>`;
      }).join('');
      grid.querySelectorAll('[data-barber-flip]').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('.v34-buy-btn')) return;
          card.classList.toggle('is-back');
        });
      });
    } catch {}
  }

  // Zero-F5 Live Auto-Update on Barber Portal too!
  let _bKnownHash = null;
  setInterval(async () => {
    if (document.hidden || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
    try {
      const r = await fetch('/health', { cache: 'no-store' });
      if (!r.ok) return;
      const h = await r.json();
      if (!_bKnownHash) { _bKnownHash = h.assets_hash || h.version; return; }
      if ((h.assets_hash || h.version) !== _bKnownHash) location.reload();
    } catch {}
  }, 60000);

  loadPortal();
  loadBarberPlansShowcaseV3212();
})();
