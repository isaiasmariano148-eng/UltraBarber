'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const fmtMoney = (cents) =>
    (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = String(msg);
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3800);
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
    barbers: [],
    services: [],
    clients: [],
    appointments: [],
    blocks: [],
    cash: [],
    stock: [],
    plans: [],
    rating: 5,
    deferredInstallPrompt: null
  };

  // --- Theme ---
  function applyTheme(theme) {
    const t = theme === 'daylight' ? 'daylight' : 'barber-gold';
    document.body.setAttribute('data-theme', t);
    localStorage.setItem('ub_theme', t);
    $('btnTheme').textContent = t === 'daylight' ? '🌙 Escuro' : '☀ Claro';
  }
  applyTheme(localStorage.getItem('ub_theme') || 'barber-gold');

  $('btnTheme').addEventListener('click', () => {
    const cur = document.body.getAttribute('data-theme');
    applyTheme(cur === 'daylight' ? 'barber-gold' : 'daylight');
  });

  // --- PWA Install & Service Worker ---
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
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

  $('btnSupport').addEventListener('click', () => {
    openModal('modalSupport');
    generateSupportPix(Math.round(Number($('supportAmount').value || 25) * 100), 'APOIO');
  });
  $('btnRate').addEventListener('click', () => openModal('modalRate'));
  $('btnTour').addEventListener('click', () => openModal('modalTour'));

  // Support Pix
  async function generateSupportPix(amountCents, label = 'APOIO') {
    try {
      const data = await api('/api/pix/support', {
        method: 'POST',
        body: JSON.stringify({ amount_cents: amountCents, label })
      });
      $('supRecipient').textContent = data.recipient;
      $('supKey').textContent = data.key;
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
    const cents = Math.round(Number($('supportAmount').value || 0) * 100);
    generateSupportPix(cents, 'APOIO');
  });

  $('btnCopySupportPix').addEventListener('click', async () => {
    const code = $('supBrCode').textContent;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Pix Copia e Cola copiado!');
    } catch {
      showToast('Selecione e copie o código Pix acima.');
    }
  });

  // Rating Modal
  $('starsBox').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-star]');
    if (!btn) return;
    state.rating = Number(btn.getAttribute('data-star'));
    $('starsBox').querySelectorAll('.star-btn').forEach((b) => {
      b.classList.toggle('on', Number(b.getAttribute('data-star')) <= state.rating);
    });
  });

  $('rateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          rating: state.rating,
          positives: $('ratePos').value,
          negatives: $('rateNeg').value
        })
      });
      $('ratePos').value = '';
      $('rateNeg').value = '';
      closeModal('modalRate');
      showToast('Obrigado pela avaliação!');
    } catch (err) {
      showToast(err.message);
    }
  });

  // --- Auth Tabs & Forms ---
  $('tabAuthLogin').addEventListener('click', () => {
    $('tabAuthLogin').classList.add('active');
    $('tabAuthRegister').classList.remove('active');
    $('loginForm').classList.remove('hidden');
    $('registerForm').classList.add('hidden');
  });
  $('tabAuthRegister').addEventListener('click', () => {
    $('tabAuthRegister').classList.add('active');
    $('tabAuthLogin').classList.remove('active');
    $('registerForm').classList.remove('hidden');
    $('loginForm').classList.add('hidden');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: $('loginEmail').value, password: $('loginPassword').value })
      });
      await boot();
      showToast('Bem-vindo de volta!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: $('regName').value,
          shop_name: $('regShop').value,
          email: $('regEmail').value,
          password: $('regPassword').value
        })
      });
      await boot();
      showToast('Barbearia criada com serviços iniciais prontos!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    $('appView').classList.add('hidden');
    $('btnLogout').classList.add('hidden');
    $('authView').classList.remove('hidden');
    $('shopSubtitle').textContent = 'Gestão de Barbearia · Nexus';
  });

  // --- Navigation Tabs ---
  document.querySelectorAll('.tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `panel-${target}`));
    });
  });

  // --- Render Functions ---
  function renderSelects() {
    const barberOpts = state.barbers.map((b) => `<option value="${b.id}">${esc(b.name)} (${b.commission_pct}%)</option>`).join('');
    $('apptBarber').innerHTML = barberOpts || '<option value="">Cadastre um barbeiro</option>';
    $('blockBarber').innerHTML = barberOpts || '<option value="">Cadastre um barbeiro</option>';
    $('filterBarber').innerHTML = `<option value="">Todos barbeiros</option>${barberOpts}`;

    const clientOpts = state.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    $('apptClient').innerHTML = clientOpts || '<option value="">Cadastre um cliente primeiro</option>';

    const svcOpts = state.services
      .map((s) => `<option value="${s.id}">${esc(s.name)} — ${fmtMoney(s.price_cents)} (${s.duration_min}m)</option>`)
      .join('');
    $('apptService').innerHTML = svcOpts || '<option value="">Cadastre um serviço</option>';
  }

  function renderAppointments() {
    const el = $('appointmentsList');
    if (!state.appointments.length) {
      el.innerHTML = '<div class="muted">Nenhum agendamento encontrado. Crie um acima ou clique em "Popular Demo".</div>';
      return;
    }
    el.innerHTML = state.appointments
      .map((a) => {
        const dt = esc(a.scheduled_at.replace('T', ' '));
        const badgeCls =
          a.status === 'concluido' ? 'badge-ok' : a.status === 'cancelado' ? 'badge-danger' : 'badge-gold';
        const actions =
          a.status === 'agendado' || a.status === 'confirmado'
            ? `<button class="btn btn-sm btn-ok" data-complete="${a.id}" type="button">✓ Concluir</button>
               ${a.whatsapp_url ? `<a class="btn btn-sm" href="${esc(a.whatsapp_url)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
               <button class="btn btn-sm btn-danger" data-cancel="${a.id}" type="button">Cancelar</button>`
            : `<span class="badge ${badgeCls}">${esc(a.status.toUpperCase())}</span>`;
        return `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${dt} · ${esc(a.client_name)} — ${esc(a.service_name)}</div>
              <div class="item-meta">Barbeiro: ${esc(a.barber_name)} · ${fmtMoney(a.price_cents)} (${a.duration_min}min) · Fidelidade: ${a.client_points} pts ${a.notes ? '· ' + esc(a.notes) : ''}</div>
            </div>
            <div class="item-actions">${actions}</div>
          </div>`;
      })
      .join('');
  }

  function renderBlocks() {
    const el = $('blocksList');
    if (!state.blocks.length) {
      el.innerHTML = '<div class="muted">Nenhum bloqueio ativo.</div>';
      return;
    }
    el.innerHTML = state.blocks
      .map(
        (b) => `
        <div class="list-item">
          <div class="item-main">
            <div class="item-title">${esc(b.barber_name)} · ${esc(b.reason)}</div>
            <div class="item-meta">${esc(b.start_at.replace('T', ' '))} até ${esc(b.end_at.replace('T', ' '))}</div>
          </div>
          <button class="btn btn-sm btn-danger" data-del-block="${b.id}" type="button">Remover</button>
        </div>`
      )
      .join('');
  }

  function renderClients() {
    const el = $('clientsList');
    const target = (state.settings && state.settings.loyalty_target) || 10;
    if (!state.clients.length) {
      el.innerHTML = '<div class="muted">Nenhum cliente cadastrado ainda.</div>';
      return;
    }
    el.innerHTML = state.clients
      .map((c) => {
        const ready = c.loyalty_points >= target;
        return `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${esc(c.name)} ${ready ? '<span class="badge badge-ok">🎁 Corte Grátis Disponível!</span>' : ''}</div>
              <div class="item-meta">WhatsApp: ${esc(c.phone || '—')} · Visitas: ${c.total_visits} · Fidelidade: <strong>${c.loyalty_points}/${target}</strong> ${c.notes ? '· ' + esc(c.notes) : ''}</div>
            </div>
            <div class="item-actions">
              ${ready ? `<button class="btn btn-sm btn-primary" data-redeem="${c.id}" type="button">Resgatar Prêmio</button>` : ''}
            </div>
          </div>`;
      })
      .join('');
  }

  function renderCashAndCommissions(dash) {
    const commEl = $('commissionsList');
    const list = (dash && dash.commissions_by_barber) || [];
    commEl.innerHTML = list.length
      ? list
          .map(
            (b) => `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${esc(b.name)} (${b.commission_pct}%)</div>
                <div class="item-meta">${b.services_count} atendimentos no mês · Bruto: ${fmtMoney(b.gross_cents)}</div>
              </div>
              <span class="badge badge-gold">Comissão: ${fmtMoney(b.commission_cents)}</span>
            </div>`
          )
          .join('')
      : '<div class="muted">Sem atendimentos concluídos neste mês.</div>';

    const cashEl = $('cashList');
    cashEl.innerHTML = state.cash.length
      ? state.cash
          .map(
            (c) => `
            <div class="list-item">
              <div class="item-main">
                <div class="item-title">${esc(c.description)}</div>
                <div class="item-meta">${esc(c.occurred_at.slice(0, 16).replace('T', ' '))} · ${esc(c.payment_method.toUpperCase())}${c.barber_name ? ' · ' + esc(c.barber_name) : ''}</div>
              </div>
              <span class="badge ${c.type === 'entrada' ? 'badge-ok' : 'badge-danger'}">${c.type === 'entrada' ? '+' : '-'} ${fmtMoney(c.amount_cents)}</span>
            </div>`
          )
          .join('')
      : '<div class="muted">Nenhuma movimentação no caixa ainda.</div>';
  }

  function renderTeamAndServices() {
    $('barbersList').innerHTML = state.barbers
      .map(
        (b) => `
        <div class="list-item">
          <div class="item-main">
            <div class="item-title">${esc(b.name)}</div>
            <div class="item-meta">${esc(b.specialty)} · Comissão: ${b.commission_pct}%</div>
          </div>
          <button class="btn btn-sm btn-danger" data-del-barber="${b.id}" type="button">Excluir</button>
        </div>`
      )
      .join('');

    $('servicesList').innerHTML = state.services
      .map(
        (s) => `
        <div class="list-item">
          <div class="item-main">
            <div class="item-title">${esc(s.name)}</div>
            <div class="item-meta">${fmtMoney(s.price_cents)} · ${s.duration_min} min</div>
          </div>
          <button class="btn btn-sm btn-danger" data-del-service="${s.id}" type="button">Excluir</button>
        </div>`
      )
      .join('');
  }

  function renderStock() {
    const el = $('stockList');
    if (!state.stock.length) {
      el.innerHTML = '<div class="muted">Nenhum item de estoque cadastrado.</div>';
      return;
    }
    el.innerHTML = state.stock
      .map((it) => {
        const low = it.qty <= it.min_qty;
        return `
          <div class="list-item">
            <div class="item-main">
              <div class="item-title">${esc(it.name)} ${low ? '<span class="badge badge-warn">Estoque Baixo</span>' : '<span class="badge badge-ok">OK</span>'}</div>
              <div class="item-meta">SKU: ${esc(it.sku || '—')} · Atual: <strong>${it.qty}</strong> · Mínimo: ${it.min_qty}</div>
            </div>
            <div class="item-actions">
              <button class="btn btn-sm" data-stock-adj="${it.id}" data-delta="-1" type="button">-1</button>
              <button class="btn btn-sm btn-primary" data-stock-adj="${it.id}" data-delta="1" type="button">+1</button>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderPlans() {
    const curPlan = (state.user && state.user.plan) || 'free';
    $('plansGrid').innerHTML = state.plans
      .map((p) => {
        const isCurrent = p.id === curPlan;
        const priceLabel = p.price_cents === 0 ? 'R$ 0 / mês' : `${fmtMoney(p.price_cents)} / mês`;
        return `
          <div class="plan-card ${p.id === 'pro' ? 'featured' : ''}">
            <div>
              <span class="badge badge-gold">${esc(p.badge)}</span>
              <h3 style="margin:8px 0 0;">${esc(p.name)}</h3>
              <div class="plan-price">${priceLabel}</div>
              <ul class="plan-list">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
            </div>
            ${
              isCurrent
                ? '<button class="btn" disabled type="button">Plano Atual</button>'
                : `<button class="btn btn-primary" data-choose-plan="${esc(p.id)}" data-plan-cents="${p.price_cents}" type="button">Ativar via Pix Oficial</button>`
            }
          </div>`;
      })
      .join('');
  }

  function fillSettingsForm() {
    if (!state.settings) return;
    $('setShopName').value = state.settings.shop_name || '';
    $('setPhone').value = state.settings.phone || '';
    $('setLoyalty').value = state.settings.loyalty_target || 10;
    $('setPixKey').value = state.settings.pix_key || '';
    $('setPixName').value = state.settings.pix_merchant_name || '';
    $('setPixCity').value = state.settings.pix_city || 'BRASIL';
  }

  // --- Data Loader ---
  async function refreshAll() {
    const dateParam = $('filterDate').value ? `date=${encodeURIComponent($('filterDate').value)}` : '';
    const barberParam = $('filterBarber').value ? `barber_id=${encodeURIComponent($('filterBarber').value)}` : '';
    const qAppt = [dateParam, barberParam].filter(Boolean).join('&');

    const [dash, barbers, services, clients, appts, blocks, cash, stock, plansRes] = await Promise.all([
      api('/api/dashboard'),
      api('/api/barbers'),
      api('/api/services'),
      api(`/api/clients${$('clientSearch').value ? '?q=' + encodeURIComponent($('clientSearch').value) : ''}`),
      api(`/api/appointments${qAppt ? '?' + qAppt : ''}`),
      api('/api/blocks'),
      api('/api/cash'),
      api('/api/inventory'),
      api('/api/plans')
    ]);

    state.barbers = barbers.barbers;
    state.services = services.services;
    state.clients = clients.clients;
    state.appointments = appts.appointments;
    state.blocks = blocks.blocks;
    state.cash = cash.entries;
    state.stock = stock.items;
    state.plans = plansRes.plans;

    $('kpiAppts').textContent = dash.appointments_today;
    $('kpiApptsSub').textContent = `${dash.appointments_completed_today} concluídos hoje`;
    $('kpiCashToday').textContent = fmtMoney(dash.cash_today.in_cents);
    $('kpiCashTodaySub').textContent = `Líquido: ${fmtMoney(dash.cash_today.net_cents)}`;
    $('kpiCashMonth').textContent = fmtMoney(dash.cash_month.in_cents);
    $('kpiCommMonth').textContent = `Comissões: ${fmtMoney(dash.cash_month.commission_cents)}`;
    $('kpiClients').textContent = dash.total_clients;
    $('kpiStockAlert').textContent =
      dash.low_stock_count > 0 ? `⚠ ${dash.low_stock_count} item(ns) baixo` : 'Estoque OK';

    renderSelects();
    renderAppointments();
    renderBlocks();
    renderClients();
    renderCashAndCommissions(dash);
    renderTeamAndServices();
    renderStock();
    renderPlans();
  }

  // --- Forms & Delegated Actions ---
  $('btnDemoSeed').addEventListener('click', async () => {
    try {
      await api('/api/demo/seed', { method: 'POST' });
      await refreshAll();
      showToast('Dados de demonstração adicionados!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          barber_id: Number($('apptBarber').value),
          client_id: Number($('apptClient').value),
          service_id: Number($('apptService').value),
          scheduled_at: $('apptDateTime').value,
          notes: $('apptNotes').value
        })
      });
      $('apptNotes').value = '';
      await refreshAll();
      showToast('Agendamento confirmado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('blockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/blocks', {
        method: 'POST',
        body: JSON.stringify({
          barber_id: Number($('blockBarber').value),
          start_at: $('blockStart').value,
          end_at: $('blockEnd').value,
          reason: $('blockReason').value
        })
      });
      await refreshAll();
      showToast('Horário bloqueado com sucesso!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('filterDate').addEventListener('change', refreshAll);
  $('filterBarber').addEventListener('change', refreshAll);
  $('btnClearFilter').addEventListener('click', () => {
    $('filterDate').value = '';
    $('filterBarber').value = '';
    refreshAll();
  });

  $('clientForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/clients', {
        method: 'POST',
        body: JSON.stringify({
          name: $('clientName').value,
          phone: $('clientPhone').value,
          notes: $('clientNotes').value
        })
      });
      $('clientName').value = '';
      $('clientPhone').value = '';
      $('clientNotes').value = '';
      await refreshAll();
      showToast('Cliente cadastrado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('clientSearch').addEventListener('input', () => refreshAll());

  $('cashForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/cash', {
        method: 'POST',
        body: JSON.stringify({
          type: $('cashType').value,
          payment_method: $('cashMethod').value,
          description: $('cashDesc').value,
          amount_cents: Math.round(Number($('cashAmount').value) * 100)
        })
      });
      $('cashDesc').value = '';
      $('cashAmount').value = '';
      await refreshAll();
      showToast('Lançamento registrado no caixa!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('chairPixForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/pix/charge', {
        method: 'POST',
        body: JSON.stringify({
          amount_cents: Math.round(Number($('chairPixAmount').value) * 100),
          txid: $('chairPixTxid').value
        })
      });
      $('chairPixCode').textContent = data.br_code;
      $('chairPixResult').classList.remove('hidden');
      showToast('Pix da cadeira gerado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnCopyChairPix').addEventListener('click', async () => {
    const code = $('chairPixCode').textContent;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Código Pix da cadeira copiado!');
    } catch {
      showToast('Copie o código acima manualmente.');
    }
  });

  $('barberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/barbers', {
        method: 'POST',
        body: JSON.stringify({
          name: $('barberName').value,
          commission_pct: Number($('barberComm').value),
          specialty: $('barberSpec').value
        })
      });
      $('barberName').value = '';
      $('barberSpec').value = '';
      await refreshAll();
      showToast('Barbeiro adicionado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('serviceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/services', {
        method: 'POST',
        body: JSON.stringify({
          name: $('serviceName').value,
          price_cents: Math.round(Number($('servicePrice').value) * 100),
          duration_min: Number($('serviceDuration').value)
        })
      });
      $('serviceName').value = '';
      $('servicePrice').value = '';
      await refreshAll();
      showToast('Serviço adicionado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('stockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          name: $('stockName').value,
          sku: $('stockSku').value,
          qty: Number($('stockQty').value),
          min_qty: Number($('stockMin').value)
        })
      });
      $('stockName').value = '';
      $('stockSku').value = '';
      await refreshAll();
      showToast('Item adicionado ao estoque!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          shop_name: $('setShopName').value,
          phone: $('setPhone').value,
          loyalty_target: Number($('setLoyalty').value),
          pix_key: $('setPixKey').value,
          pix_merchant_name: $('setPixName').value,
          pix_city: $('setPixCity').value,
          theme: document.body.getAttribute('data-theme')
        })
      });
      state.settings = res.settings;
      $('shopSubtitle').textContent = state.settings.shop_name;
      await refreshAll();
      showToast('Configurações salvas!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnExportLgpd').addEventListener('click', async () => {
    try {
      const data = await api('/api/export/json');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ultrabarber-lgpd-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Backup LGPD JSON exportado!');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Global delegated clicks for dynamic list buttons
  document.addEventListener('click', async (e) => {
    const compBtn = e.target.closest('[data-complete]');
    if (compBtn) {
      try {
        const res = await api(`/api/appointments/${compBtn.getAttribute('data-complete')}/complete`, {
          method: 'POST',
          body: JSON.stringify({ payment_method: 'pix' })
        });
        await refreshAll();
        showToast(
          `Concluído! Caixa +${fmtMoney(res.price_cents)} · Comissão ${fmtMoney(res.commission_cents)} · +1 pt fidelidade`
        );
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const cancelBtn = e.target.closest('[data-cancel]');
    if (cancelBtn) {
      try {
        await api(`/api/appointments/${cancelBtn.getAttribute('data-cancel')}/cancel`, { method: 'POST' });
        await refreshAll();
        showToast('Agendamento cancelado.');
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const delBlock = e.target.closest('[data-del-block]');
    if (delBlock) {
      await api(`/api/blocks/${delBlock.getAttribute('data-del-block')}`, { method: 'DELETE' }).catch(() => {});
      await refreshAll();
      return;
    }

    const redeemBtn = e.target.closest('[data-redeem]');
    if (redeemBtn) {
      try {
        await api(`/api/clients/${redeemBtn.getAttribute('data-redeem')}/redeem`, { method: 'POST' });
        await refreshAll();
        showToast('Corte grátis resgatado do Cartão Fidelidade!');
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const delBarber = e.target.closest('[data-del-barber]');
    if (delBarber) {
      await api(`/api/barbers/${delBarber.getAttribute('data-del-barber')}`, { method: 'DELETE' }).catch(() => {});
      await refreshAll();
      return;
    }

    const delSvc = e.target.closest('[data-del-service]');
    if (delSvc) {
      await api(`/api/services/${delSvc.getAttribute('data-del-service')}`, { method: 'DELETE' }).catch(() => {});
      await refreshAll();
      return;
    }

    const stockAdj = e.target.closest('[data-stock-adj]');
    if (stockAdj) {
      try {
        await api(`/api/inventory/${stockAdj.getAttribute('data-stock-adj')}/adjust`, {
          method: 'POST',
          body: JSON.stringify({ delta: Number(stockAdj.getAttribute('data-delta')), reason: 'Ajuste rápido' })
        });
        await refreshAll();
      } catch (err) {
        showToast(err.message);
      }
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
        $('authView').classList.add('hidden');
        $('appView').classList.remove('hidden');
        $('btnLogout').classList.remove('hidden');
        $('shopSubtitle').textContent = (me.settings && me.settings.shop_name) || me.user.shop_name;
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const defaultDt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(Math.min(20, now.getHours() + 1))}:00`;
        if (!$('apptDateTime').value) $('apptDateTime').value = defaultDt;
        fillSettingsForm();
        await refreshAll();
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
