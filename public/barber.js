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

  $('payoutType').addEventListener('change', () => {
    $('partialValWrap').classList.toggle('hidden', $('payoutType').value !== 'parcial');
  });

  $('btnPrintStmt').addEventListener('click', () => window.print());

  $('barberLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = qrToken
        ? { token: qrToken, pin: $('bPinInput').value }
        : { barber_code: $('bCodeInput').value.trim(), pin: $('bPinInput').value };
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
      if (data.shop && data.shop.theme) document.body.setAttribute('data-theme', data.shop.theme);
      $('portalShopName').textContent = `${data.shop.name} · ${data.barber.name}`;
      $('portalBarberSub').textContent = `Código: ${data.barber.barber_code} · Comissão: ${data.barber.commission_pct}% · Somente Leitura`;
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

      $('bSalesList').innerHTML = data.sales_history.length
        ? data.sales_history
            .map(
              (s) => `
              <div class="list-item">
                <div class="item-main">
                  <div class="item-title">#${s.id} · ${esc(s.client_label)} · Total ${fmtMoney(s.total_cents)}</div>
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
      pollTimer = setInterval(() => loadPortal().catch(() => {}), 5000);
    } catch {
      $('barberLoginView').classList.remove('hidden');
      $('barberAppView').classList.add('hidden');
    }
  }

  loadPortal();
})();
