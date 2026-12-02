'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmtMoney = (cents) => (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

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
  $('btnPrintDetail').addEventListener('click', () => window.print());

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
      $('supKey').textContent = data.key;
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
    generateSupportPix(Math.round(Number($('supportAmount').value || 0) * 100), 'APOIO');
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

  // --- Auth ---
  $('tabAuthLogin').addEventListener('click', () => {
    $('tabAuthLogin').classList.add('active'); $('tabAuthRegister').classList.remove('active');
    $('loginForm').classList.remove('hidden'); $('registerForm').classList.add('hidden');
  });
  $('tabAuthRegister').addEventListener('click', () => {
    $('tabAuthRegister').classList.add('active'); $('tabAuthLogin').classList.remove('active');
    $('registerForm').classList.remove('hidden'); $('loginForm').classList.add('hidden');
  });
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: $('loginEmail').value, password: $('loginPassword').value }) });
      await boot();
      showToast('Bem-vindo de volta!');
    } catch (err) { showToast(err.message); }
  });
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ name: $('regName').value, shop_name: $('regShop').value, email: $('regEmail').value, password: $('regPassword').value }) });
      await boot();
      showToast('Barbearia criada com 15 dias grátis completos!');
    } catch (err) { showToast(err.message); }
  });
  $('btnLogout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    $('appView').classList.add('hidden');
    $('btnLogout').classList.add('hidden');
    $('authView').classList.remove('hidden');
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
      banner.className = 'status-banner banner-info';
      txt.textContent = `✨ Nova versão v${upd.latest_version} do UltraBarber disponível (atualização sutil).`;
      act.href = upd.release_url;
      act.classList.remove('hidden');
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
      el.innerHTML = '<div class="muted">Clique nos serviços ou produtos ao lado para montar a comanda.</div>';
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
      const payload = {
        barber_id: Number($('saleBarberSelect').value) || undefined,
        barber_code: $('saleBarberCode').value.trim() || undefined,
        client_id: Number($('saleClientSelect').value) || undefined,
        client_label: $('saleClientLabel').value.trim() || 'Cliente 01',
        payment_status: $('salePayStatus').value,
        payment_method: $('salePayMethod').value,
        payment_notes: $('salePayNotes').value,
        notes: $('saleNotes').value,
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
    $('salesList').innerHTML = state.sales.length
      ? state.sales.map((s) => {
          const itemsTxt = (s.items || []).map((i) => `${i.qty}x ${i.name}`).join(', ');
          const isPend = s.payment_status === 'pendente';
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">#${s.id} · ${esc(s.client_label)} · ${fmtMoney(s.total_cents)} ${isPend ? '<span class="badge badge-warn">PENDENTE</span>' : '<span class="badge badge-ok">PAGO</span>'}</div>
                <div class="item-meta">Barbeiro [${esc(s.barber_code)}] ${esc(s.barber_name)} (Comissão ${fmtMoney(s.commission_cents)}) · ${esc(s.payment_method.toUpperCase())} · ${esc(itemsTxt)}</div>
              </div>
              <div class="item-actions">
                ${isPend ? `<button class="btn btn-sm btn-ok" data-pay-sale="${s.id}" type="button">✓ Quitar</button>` : ''}
                <button class="btn btn-sm" data-edit-sale="${s.id}" type="button">✎ Editar</button>
              </div>
            </div>`;
        }).join('')
      : '<div class="muted">Nenhuma venda registrada ainda.</div>';
  }

  function renderAppointments() {
    $('appointmentsList').innerHTML = state.appointments.length
      ? state.appointments.map((a) => {
          const actions = (a.status === 'agendado' || a.status === 'confirmado')
            ? `<button class="btn btn-sm btn-ok" data-complete="${a.id}" type="button">✓ Concluir</button>
               ${a.whatsapp_url ? `<a class="btn btn-sm" href="${esc(a.whatsapp_url)}" target="_blank" rel="noopener">WhatsApp Cliente</a>` : ''}
               ${a.owner_alert_url ? `<a class="btn btn-sm" href="${esc(a.owner_alert_url)}" target="_blank" rel="noopener">Alertar Dono</a>` : ''}
               <button class="btn btn-sm btn-danger" data-cancel="${a.id}" type="button">Cancelar</button>`
            : `<span class="badge ${a.status === 'concluido' ? 'badge-ok' : 'badge-danger'}">${esc(a.status.toUpperCase())}</span>`;
          return `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${esc(a.scheduled_at.replace('T', ' '))} · ${esc(a.client_name)} — ${esc(a.service_name)}</div>
                <div class="item-meta">Barbeiro [${esc(a.barber_code)}] ${esc(a.barber_name)} · ${fmtMoney(a.price_cents)} ${a.notes ? '· ' + esc(a.notes) : ''}</div>
              </div>
              <div class="item-actions">${actions}</div>
            </div>`;
        }).join('')
      : '<div class="muted">Nenhum agendamento encontrado.</div>';
  }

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

    $('servicesList').innerHTML = state.services.map((s) => `
      <div class="list-item">
        <div class="item-main">
          <div class="item-title">#${s.code_num} · ${esc(s.name)}</div>
          <div class="item-meta">${fmtMoney(s.price_cents)} · ${s.duration_min} min</div>
        </div>
        <button class="btn btn-sm btn-danger" data-del-service="${s.id}" type="button">Excluir</button>
      </div>`).join('');
  }

  function renderStock() {
    $('stockList').innerHTML = state.stock.length
      ? state.stock.map((it) => {
          const low = it.qty <= it.min_qty;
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
  }

  function renderPlans() {
    const curPlan = (state.user && state.user.plan) || 'free';
    $('plansGrid').innerHTML = state.plans.map((p) => {
      const isCurrent = p.id === curPlan && !(state.license && state.license.trial_active);
      return `
        <div class="plan-card ${p.id === 'pro' ? 'featured' : ''}">
          <div>
            <span class="badge badge-gold">${esc(p.badge)}</span>
            <h3 style="margin:6px 0 0;">${esc(p.name)}</h3>
            <div class="plan-price">${p.price_cents === 0 ? 'R$ 0 / mês' : fmtMoney(p.price_cents) + ' / mês'}</div>
            <ul class="plan-list">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          </div>
          ${isCurrent ? '<button class="btn" disabled type="button">Plano Atual</button>' : `<button class="btn btn-primary" data-choose-plan="${esc(p.id)}" data-plan-cents="${p.price_cents}" type="button">Ativar via Pix Oficial</button>`}
        </div>`;
    }).join('');
  }

  async function updateModularQuote() {
    try {
      const res = await api(`/api/plans/modular?shops=${encodeURIComponent($('modShops').value)}&extra_barbers=${encodeURIComponent($('modExtraBarbers').value || 0)}`);
      const q = res.quote;
      $('modQuoteDisplay').textContent = `${fmtMoney(q.total_price_cents)} / mês (${q.shops_count} barbearias · ${q.total_barbers} barbeiros)`;
      $('btnActivateModular').dataset.cents = String(q.total_price_cents);
    } catch {}
  }
  $('modShops').addEventListener('change', updateModularQuote);
  $('modExtraBarbers').addEventListener('input', updateModularQuote);
  $('btnActivateModular').addEventListener('click', () => {
    const cents = Number($('btnActivateModular').dataset.cents || 9990);
    $('supportAmount').value = (cents / 100).toFixed(2);
    openModal('modalSupport');
    generateSupportPix(cents, 'EMPRESAS');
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
  }

  $('setLogoFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 180 * 1024) return showToast('Escolha uma logo de até 180 KB (PNG/JPG/WebP).');
    const reader = new FileReader();
    reader.onload = () => { state.pendingLogoData = String(reader.result || ''); showToast('Logo carregada! Clique em "Salvar Configurações".'); };
    reader.readAsDataURL(file);
  });

  // --- Data Loader ---
  async function refreshAll() {
    const dateParam = $('filterDate').value ? `date=${encodeURIComponent($('filterDate').value)}` : '';
    const barberParam = $('filterBarber').value ? `barber_id=${encodeURIComponent($('filterBarber').value)}` : '';
    const qAppt = [dateParam, barberParam].filter(Boolean).join('&');

    const [dash, barbers, services, clients, appts, blocks, sales, cash, payouts, stock, plansRes] = await Promise.all([
      api('/api/dashboard'),
      api('/api/barbers'),
      api('/api/services'),
      api(`/api/clients${$('clientSearch').value ? '?q=' + encodeURIComponent($('clientSearch').value) : ''}`),
      api(`/api/appointments${qAppt ? '?' + qAppt : ''}`),
      api('/api/blocks'),
      api('/api/sales'),
      api('/api/cash'),
      api('/api/payouts'),
      api('/api/inventory'),
      api('/api/plans')
    ]);

    state.license = dash.license;
    state.barbers = barbers.barbers;
    state.services = services.services;
    state.clients = clients.clients;
    state.appointments = appts.appointments;
    state.blocks = blocks.blocks;
    state.sales = sales.sales;
    state.cash = cash.entries;
    state.payouts = payouts.payouts;
    state.stock = stock.items;
    state.plans = plansRes.plans;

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
  }

  // --- Form Submissions ---
  $('btnDemoSeed').addEventListener('click', async () => {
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

  $('clientForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/clients', { method: 'POST', body: JSON.stringify({ name: $('clientName').value, phone: $('clientPhone').value, notes: $('clientNotes').value }) });
      $('clientName').value = ''; $('clientPhone').value = ''; $('clientNotes').value = '';
      await refreshAll();
      showToast('Cliente cadastrado!');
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
    $('barberFormTitle').textContent = 'Cadastrar Barbeiro (com Código & Senha Própria)';
    $('btnCancelBarberEdit').classList.add('hidden');
  }
  $('btnCancelBarberEdit').addEventListener('click', resetBarberForm);

  $('serviceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/services', { method: 'POST', body: JSON.stringify({ code_num: $('serviceCodeNum').value ? Number($('serviceCodeNum').value) : undefined, name: $('serviceName').value, price_cents: Math.round(Number($('servicePrice').value) * 100), duration_min: Number($('serviceDuration').value) }) });
      $('serviceCodeNum').value = ''; $('serviceName').value = ''; $('servicePrice').value = '';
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
        theme: $('themeSelect').value
      };
      if (state.pendingLogoData !== undefined) body.logo_data_url = state.pendingLogoData;
      const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
      state.settings = res.settings;
      state.pendingLogoData = undefined;
      applyBrandHeader();
      await refreshAll();
      showToast('Configurações e identidade visual salvas!');
    } catch (err) { showToast(err.message); }
  });

  $('adminPinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings/admin-pin', { method: 'PUT', body: JSON.stringify({ current_pin: $('curAdminPin').value, new_pin: $('newAdminPin').value }) });
      $('curAdminPin').value = ''; $('newAdminPin').value = '';
      showToast('Senha Mestra de Ações Críticas atualizada!');
    } catch (err) { showToast(err.message); }
  });

  $('btnCheckUpdate').addEventListener('click', async () => {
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
      const method = window.prompt('Forma de pagamento (pix, dinheiro, cartao_debito, cartao_credito, outros):', 'pix');
      if (!method) return;
      try {
        await api(`/api/sales/${paySale.getAttribute('data-pay-sale')}/pay`, { method: 'POST', body: JSON.stringify({ payment_method: method.trim().toLowerCase() }) });
        await refreshAll();
        showToast('Venda pendente quitada e lançada no caixa!');
      } catch (err) { showToast(err.message); }
      return;
    }

    const editSale = e.target.closest('[data-edit-sale]');
    if (editSale) {
      const pin = window.prompt('Informe a Senha Mestra para editar esta venda:');
      if (!pin) return;
      const newNotes = window.prompt('Novas observações da venda:', '');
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
        $('barberFormTitle').textContent = `Editando Barbeiro: [${b.barber_code}] ${b.name}`;
        $('btnCancelBarberEdit').classList.remove('hidden');
      }
      return;
    }

    const stmtBtn = e.target.closest('[data-barber-stmt]');
    if (stmtBtn) {
      try {
        const res = await api(`/api/barbers/${stmtBtn.getAttribute('data-barber-stmt')}/statement`);
        const b = res.barber; const bal = res.balances;
        $('detailModalTitle').textContent = `Extrato de Comissões — [${b.barber_code}] ${b.name}`;
        $('detailModalBody').innerHTML = `
          <p class="muted">${esc(res.shop_name)} · Status: ${b.active ? 'ATIVO' : 'DESATIVADO (Histórico Preservado)'} · Comissão: ${b.commission_pct}%</p>
          <div class="list" style="margin-bottom:10px;">
            <div class="list-item"><strong>Total Comissões Acumuladas</strong><span>${fmtMoney(bal.commission_earned_cents)}</span></div>
            <div class="list-item"><strong>Total Pago (Comprovado)</strong><span>${fmtMoney(bal.commission_paid_cents)}</span></div>
            <div class="list-item"><strong>Saldo a Receber</strong><strong style="color:var(--gold);">${fmtMoney(bal.commission_balance_cents)}</strong></div>
          </div>
          <h4>Comprovantes Pagos</h4>
          <div class="list" style="margin-bottom:10px;">${res.payouts.length ? res.payouts.map((p) => `<div class="list-item"><span>${esc(p.paid_at.slice(0, 16))} · ${esc(p.payout_type.toUpperCase())} · ${esc(p.receipt_hash)}</span><strong>${fmtMoney(p.amount_cents)}</strong></div>`).join('') : '<div class="muted">Nenhum.</div>'}</div>
          <h4>Vendas Registradas (${res.sales.length})</h4>
          <div class="list">${res.sales.slice(0, 30).map((s) => `<div class="list-item"><span>#${s.id} · ${esc(s.created_at.slice(0, 16))} · ${esc(s.client_label)}</span><strong>Comissão ${fmtMoney(s.commission_cents)}</strong></div>`).join('')}</div>`;
        openModal('modalDetail');
      } catch (err) { showToast(err.message); }
      return;
    }

    const delBarber = e.target.closest('[data-del-barber]');
    if (delBarber) {
      const pin = window.prompt('Informe a Senha Mestra para desativar este barbeiro (todo o histórico e comissões ficarão salvos):');
      if (!pin) return;
      try {
        await api(`/api/barbers/${delBarber.getAttribute('data-del-barber')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) });
        await refreshAll();
        showToast('Barbeiro desativado com segurança. Histórico preservado para impressão!');
      } catch (err) { showToast(err.message); }
      return;
    }

    const delSvc = e.target.closest('[data-del-service]');
    if (delSvc) { await api(`/api/services/${delSvc.getAttribute('data-del-service')}`, { method: 'DELETE' }).catch(() => {}); await refreshAll(); return; }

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
      const pin = window.prompt('Informe a Senha Mestra para excluir este produto do estoque:');
      if (!pin) return;
      try { await api(`/api/inventory/${delStock.getAttribute('data-del-stock')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) }); await refreshAll(); showToast('Produto excluído.'); }
      catch (err) { showToast(err.message); }
      return;
    }

    const delCash = e.target.closest('[data-del-cash]');
    if (delCash) {
      const pin = window.prompt('Informe a Senha Mestra para excluir este lançamento de caixa:');
      if (!pin) return;
      try { await api(`/api/cash/${delCash.getAttribute('data-del-cash')}`, { method: 'DELETE', body: JSON.stringify({ admin_pin: pin }) }); await refreshAll(); showToast('Lançamento removido (auditado).'); }
      catch (err) { showToast(err.message); }
      return;
    }

    const planBtn = e.target.closest('[data-choose-plan]');
    if (planBtn) {
      const planId = planBtn.getAttribute('data-choose-plan').toUpperCase();
      const cents = Number(planBtn.getAttribute('data-plan-cents') || 0);
      $('supportAmount').value = (cents / 100).toFixed(2);
      openModal('modalSupport');
      generateSupportPix(cents, `PLANO${planId}`);
    }
  });

  // --- Boot ---
  async function boot() {
    try {
      const me = await api('/api/auth/me');
      if (me.authenticated && me.user) {
        state.user = me.user;
        state.settings = me.settings;
        state.license = me.license;
        state.update = me.update;
        $('authView').classList.add('hidden');
        $('appView').classList.remove('hidden');
        $('btnLogout').classList.remove('hidden');
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        if (!$('apptDateTime').value) $('apptDateTime').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(Math.min(20, now.getHours() + 1))}:00`;
        applyBrandHeader();
        fillSettingsForm();
        await refreshAll();
        updateModularQuote();
      } else {
        $('authView').classList.remove('hidden');
        $('appView').classList.add('hidden');
        $('btnLogout').classList.add('hidden');
      }
    } catch {
      $('authView').classList.remove('hidden');
    }
  }

  boot();
})();
