(function () {
  'use strict';

  function todayLocalStr(offsetDays = 0) {
    const d = new Date();
    if (offsetDays) d.setDate(d.getDate() + offsetDays);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  const state = {
    shop: null,
    services: [],
    barbers: [],
    client: null,
    history: [],
    searchQuery: '',
    booking: {
      serviceIds: [],
      barberId: 0,
      date: todayLocalStr(),
      scheduledAt: '',
      slots: [],
      nextDates: [],
      prepayMethod: 'na_barbearia',
      clientName: '',
      clientPhone: '',
      conflictMsg: '',
      prepayStatus: null
    },
    alarmEnabled: localStorage.getItem('ub_cli_alarm_enabled') !== '0',
    alarmTimer: null,
    marqueePaused: false,
    marqueeRaf: null
  };

  const urlParams = new URLSearchParams(window.location.search);
  const waPrefillPhone = (urlParams.get('wa') || urlParams.get('phone') || urlParams.get('tel') || '').trim();
  if (waPrefillPhone) state.booking.clientPhone = waPrefillPhone;
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  const slugFromPath = pathParts[0] === 'agendar' && pathParts[1] ? decodeURIComponent(pathParts[1]) : '';
  const shopSlug = urlParams.get('slug') || urlParams.get('s') || slugFromPath || '';
  const shopUid = urlParams.get('uid') || urlParams.get('u') || '';
  const isPreview = urlParams.get('preview') === '1';

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function brl(cents) {
    return window.UBMundo.dinheiro(cents);
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function brDateTime(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]} às ${m[4]}` : String(iso || '');
  }

  function amenitySvg(icon) {
    const icons = {
      wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>',
      ac: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="8" rx="2"/><path d="M6 16c0 2 1 3 1 4"/><path d="M12 16c0 2 1 3 1 4"/><path d="M18 16c0 2 1 3 1 4"/></svg>',
      cafe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>',
      tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>',
      parking: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 17V7h4a3 3 0 0 1 0 6H9"/></svg>',
      drinks: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 22h8"/><path d="M12 11v11"/><path d="M19 3H5l7 8 7-8Z"/></svg>',
      frigobar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="5" y1="10" x2="19" y2="10"/><line x1="9" y1="6" x2="9" y2="7"/><line x1="9" y1="14" x2="9" y2="16"/></svg>',
      games: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="15" y1="13" x2="15.01" y2="13"/><line x1="18" y1="11" x2="18.01" y2="11"/><rect x="2" y="6" width="20" height="12" rx="4"/></svg>',
      access_wheel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4" r="2"/><path d="M12 8v5h5l2 5"/><circle cx="10" cy="17" r="4"/></svg>',
      access_visual: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
      access_audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/></svg>'
    };
    return icons[icon] || '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  }

  function renderShopHeader() {
    const s = state.shop;
    if (!s) return;
    document.title = `${s.shop_name} — Agendamento Online`;
    $('shopName').textContent = s.shop_name;
    $('shopHoursBadge').textContent = `${s.open_hour || '09:00'} – ${s.close_hour || '20:00'}`;
    const logoWrap = $('shopLogoWrap');
    if (s.logo_data_url) {
      logoWrap.innerHTML = `<img src="${esc(s.logo_data_url)}" alt="Logo" style="width:100%;height:100%;object-fit:cover;border-radius:9px;" />`;
    } else {
      logoWrap.innerHTML = `<img src="/icon-192.png" alt="UltraBarber" style="width:100%;height:100%;object-fit:cover;border-radius:9px;" />`;
    }

    // Footer details
    if (s.address) {
      $('footerAddressRow').style.display = 'flex';
      $('footerAddressText').textContent = s.address;
      $('footerMapsBtn').href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.address)}`;
    } else {
      $('footerAddressRow').style.display = 'none';
    }
    const phone = s.owner_whatsapp || s.phone || '';
    if (phone) {
      $('footerPhoneRow').style.display = 'flex';
      $('footerPhoneText').textContent = phone;
      const digits = phone.replace(/\D/g, '');
      const br = digits.length <= 11 ? `55${digits}` : digits;
      $('footerWaBtn').href = `https://wa.me/${br}`;
      $('footerCopyPhoneBtn').onclick = () => {
        navigator.clipboard?.writeText(phone).then(() => toast('Telefone copiado!')).catch(() => toast(phone));
      };
    } else {
      $('footerPhoneRow').style.display = 'none';
    }
    const payLabels = { pix: 'Pix', cartao_credito: 'Cartão de Crédito', cartao_debito: 'Cartão de Débito', dinheiro: 'Dinheiro' };
    $('footerPayPills').innerHTML = (s.accepted_pay_methods || ['pix', 'dinheiro'])
      .map((m) => `<span class="pay-pill">${esc(payLabels[m] || m)}</span>`).join('');

    const cancelWrap = $('footerCancelPolicyWrap');
    const cancelTxtEl = $('footerCancelPolicyText');
    if (cancelWrap && cancelTxtEl) {
      if (s.cancel_show_to_client !== false) {
        cancelTxtEl.textContent = buildCancelPolicyText();
        cancelWrap.style.display = 'block';
      } else {
        cancelWrap.style.display = 'none';
      }
    }

    const units = state.units || [];
    if (units.length) {
      $('footerUnitsWrap').style.display = 'block';
      $('footerUnitsList').innerHTML = units.map((u) => `
        <div class="footer-row">
          <div>
            <div style="font-weight:700;font-size:13px;">${esc(u.name)}</div>
            <div style="font-size:11.5px;color:#93a1b8;">${esc(u.address || u.phone || '')}</div>
          </div>
          ${u.address ? `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(u.address)}" target="_blank" rel="noopener" class="icon-action-btn">Mapa ↗</a>` : ''}
        </div>
      `).join('');
    } else {
      $('footerUnitsWrap').style.display = 'none';
    }
  }

  function renderAmenities() {
    const s = state.shop;
    if (!s) return;
    const raw = Array.isArray(s.amenities) ? s.amenities : [];
    const active = raw.filter((a) => a.enabled);
    const inactive = s.show_unavailable_amenities ? raw.filter((a) => !a.enabled) : [];
    const list = [...active, ...inactive];
    const sec = $('amenitiesSection');
    if (!list.length) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    const makeHtml = (items) => items.map((a) => `
      <div class="amenity-item ${a.enabled ? 'on' : 'off'}" title="${esc(a.label)}${a.enabled ? ' (Disponível)' : ' (Indisponível)'}">
        <div class="amenity-box">${amenitySvg(a.icon)}</div>
        <div class="amenity-label">${esc(a.label)}</div>
      </div>
    `).join('');

    // Duplicate items cleanly for seamless infinite marquee loop!
    const track = $('amenitiesTrack');
    track.innerHTML = makeHtml(list);
    // Repeats the items only when they really slide sideways; otherwise each one would show twice.
    const shouldLoop = getComputedStyle(track).flexWrap === 'nowrap' && track.scrollWidth > $('amenitiesViewport').clientWidth + 4;
    if (shouldLoop) track.innerHTML += makeHtml(list);
    document.querySelector('.amenity-controls')?.classList.toggle('hidden', !shouldLoop);
    startAmenitiesMarquee(shouldLoop);
  }

  function startAmenitiesMarquee(shouldLoop) {
    if (state.marqueeRaf) cancelAnimationFrame(state.marqueeRaf);
    const vp = $('amenitiesViewport');
    if (!vp || !shouldLoop) return;
    let lastTs = 0;
    const speedPxPerSec = 24; // smooth readable continuous glide
    function step(ts) {
      if (!lastTs) lastTs = ts;
      const dt = Math.min(50, ts - lastTs) / 1000;
      lastTs = ts;
      if (!state.marqueePaused) {
        const half = vp.scrollWidth / 2;
        if (half > 0) {
          vp.scrollLeft += speedPxPerSec * dt;
          if (vp.scrollLeft >= half) vp.scrollLeft -= half;
        }
      }
      state.marqueeRaf = requestAnimationFrame(step);
    }
    state.marqueeRaf = requestAnimationFrame(step);
  }

  function bindAmenitiesInteraction() {
    const vp = $('amenitiesViewport');
    if (!vp) return;
    const pause = () => { state.marqueePaused = true; clearTimeout(vp._resumeT); };
    const resumeLater = () => {
      clearTimeout(vp._resumeT);
      vp._resumeT = setTimeout(() => { state.marqueePaused = false; }, 1800);
    };
    vp.addEventListener('mouseenter', pause);
    vp.addEventListener('mouseleave', resumeLater);
    vp.addEventListener('touchstart', pause, { passive: true });
    vp.addEventListener('touchend', resumeLater, { passive: true });

    // Mouse drag support on desktop
    let dragging = false;
    let startX = 0;
    let startScroll = 0;
    vp.addEventListener('mousedown', (e) => { dragging = true; pause(); startX = e.pageX; startScroll = vp.scrollLeft; });
    window.addEventListener('mousemove', (e) => { if (!dragging) return; vp.scrollLeft = startScroll - (e.pageX - startX); });
    window.addEventListener('mouseup', () => { if (dragging) { dragging = false; resumeLater(); } });

    $('btnAmenityPrev').onclick = () => {
      pause();
      const half = vp.scrollWidth / 2;
      if (vp.scrollLeft < 100 && half > 0) vp.scrollLeft += half;
      vp.scrollBy({ left: -140, behavior: 'smooth' });
      resumeLater();
    };
    $('btnAmenityNext').onclick = () => {
      pause();
      vp.scrollBy({ left: 140, behavior: 'smooth' });
      resumeLater();
    };
  }

  function renderServices() {
    const q = state.searchQuery.trim().toLowerCase();
    const showPrices = state.shop ? state.shop.client_show_prices !== false : true;
    const filtered = state.services.filter((sv) => !q || sv.name.toLowerCase().includes(q) || String(sv.category || '').toLowerCase().includes(q));
    const list = $('servicesList');
    if (!state.services.length) {
      list.innerHTML = `
        <div style="text-align:center;color:#fde68a;background:rgba(245,158,11,0.09);border:1px solid rgba(245,158,11,0.35);border-radius:14px;padding:18px 14px;font-size:13px;line-height:1.5;">
          <div style="font-size:15px;font-weight:800;margin-bottom:6px;">📋 Dados de serviços indisponíveis</div>
          <div style="color:#cbd5e1;margin-bottom:12px;">Consulte os serviços diretamente na barbearia. Você ainda pode reservar um horário de <strong>30 minutos</strong> agora mesmo:</div>
          <button type="button" id="btnAgendarAvulsoNoSvc" class="btn-agendar" style="padding:10px 18px;font-size:13px;">📅 Escolher Data e Horário (30 min)</button>
        </div>`;
      const btnAv = $('btnAgendarAvulsoNoSvc');
      if (btnAv) {
        btnAv.addEventListener('click', () => {
          if (isPreview) { toast('Prévia ao vivo — botão ativo no link real!'); return; }
          openBookingFlow([]);
        });
      }
      return;
    }
    if (!filtered.length) {
      list.innerHTML = `<div style="text-align:center;color:#93a1b8;padding:24px 12px;font-size:13px;">Nenhum serviço encontrado para "${esc(state.searchQuery)}".</div>`;
      return;
    }
    list.innerHTML = filtered.map((sv) => `
      <article class="service-card">
        <img class="service-photo" src="${esc(sv.photo_url || '/gallery/corte-degrade.jpg')}" alt="${esc(sv.name)}" loading="lazy" />
        <div class="service-info">
          <div class="service-name">${esc(sv.name)}</div>
          <div class="service-duration">${sv.duration_min} min</div>
          ${showPrices ? `<div class="service-price">${brl(sv.price_cents)}</div>` : ''}
        </div>
        <button type="button" class="btn-agendar" data-agendar-id="${sv.id}">Agendar</button>
      </article>
    `).join('');

    list.querySelectorAll('[data-agendar-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isPreview) { toast('Prévia ao vivo — clique em Agendar funciona no link real!'); return; }
        openBookingFlow([Number(btn.dataset.agendarId)]);
      });
    });
  }

  function renderReviewsTicker() {
    // Only ratings left by real clients of this shop; without any, the area stays hidden.
    const data = state.reviews || {};
    const reviews = data.list || [];
    const has = Number(data.count) > 0;
    const starBtn = $('btnOpenReviewsModal');
    if (starBtn) {
      starBtn.style.display = has ? '' : 'none';
      starBtn.textContent = has ? `★ ${Number(data.average).toFixed(1).replace('.', ',')} (${data.count})` : '';
    }
    const bar = $('reviewsTickerBar');
    if (bar) bar.style.display = reviews.length ? '' : 'none';
    if (!has) return;
    const track = $('reviewsTickerTrack');
    if (track) {
      const html = reviews.map((rv) => `<span><strong style="color:#fbbf24;">★ ${rv.rating}</strong> "${esc(rv.text)}" — <em>${esc(rv.author)}</em></span>`).join('');
      track.innerHTML = html + html;
    }
    const openReviews = () => {
      openModal('authModal');
      $('authModalTitle').textContent = `★ Avaliações dos clientes (${data.count})`;
      $('authModalBody').innerHTML = !reviews.length ? '<p class="muted">As avaliações recebidas não têm comentário.</p>' : reviews.map((rv) => `
        <div class="selected-services-box" style="margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;font-size:13px;"><strong>${esc(rv.author)}</strong><span style="color:#fbbf24;font-weight:800;">★ ${rv.rating}</span></div>
          <div style="font-size:12.5px;color:#cbd5e1;margin-top:4px;">"${esc(rv.text)}"</div>
        </div>
      `).join('');
    };
    $('btnOpenReviewsModal')?.addEventListener('click', openReviews);
    $('reviewsTickerBar')?.addEventListener('click', openReviews);
  }

  function renderProducts() {
    const sec = $('productsSection');
    const list = $('productsList');
    if (!sec || !list) return;
    const prods = state.products || [];
    if (!prods.length) { sec.style.display = 'none'; return; }
    sec.style.display = 'block';
    const showPrices = state.shop ? state.shop.client_show_prices !== false : true;
    list.innerHTML = prods.map((p) => `
      <article class="service-card">
        <img class="service-photo" src="${esc(p.photo_url || '/gallery/produtos-barbearia.jpg')}" alt="${esc(p.name)}" loading="lazy" />
        <div class="service-info">
          <div class="service-name">${esc(p.name)}</div>
          <div class="service-duration">Em estoque (${p.qty} un.)</div>
          ${showPrices ? `<div class="service-price">${brl(p.sell_price_cents)}</div>` : ''}
        </div>
        <span class="no-app-pill" style="font-size:11px;">Na barbearia</span>
      </article>
    `).join('');
  }

  function renderClientAccess() {
    const c = state.client;
    if (c) {
      $('guestAccessView').style.display = 'none';
      $('loggedAccessView').style.display = 'block';
      $('clientAvatarLetter').textContent = (c.name || 'C').slice(0, 1).toUpperCase();
      $('clientLoggedName').textContent = c.name;
      if ($('btnOpenProfile')) $('btnOpenProfile').style.display = c.shop_only ? 'none' : '';
      $('clientLoggedSub').textContent = c.shop_only ? 'Acesso enviado pela barbearia' : c.phone ? `${c.phone} • Dados salvos` : c.email;
    } else {
      $('guestAccessView').style.display = 'block';
      $('loggedAccessView').style.display = 'none';
    }

    const last = state.history && state.history[0];
    const repeatBtn = $('btnRepeatLast');
    if (last) {
      repeatBtn.style.display = 'block';
      const showPrices = state.shop ? state.shop.client_show_prices !== false : true;
      repeatBtn.textContent = `Repetir último corte • ${last.service_name}${showPrices ? ` (${brl(last.current_price_cents)})` : ''}`;
      repeatBtn.onclick = () => openBookingFlow([last.service_id], last.barber_id || 0);
    } else {
      repeatBtn.style.display = 'none';
    }
  }

  function openModal(id) { $(id).classList.add('open'); }
  function closeModal(id) { $(id).classList.remove('open'); }

  // --- Booking Flow with Real-Time Slots & Anti-Conflict ---
  async function openBookingFlow(serviceIds, preferredBarberId = 0) {
    state.booking.serviceIds = [...serviceIds];
    state.booking.barberId = preferredBarberId || 0;
    state.booking.date = todayLocalStr();
    state.booking.scheduledAt = '';
    state.booking.conflictMsg = '';
    state.booking.prepayMethod = state.shop?.client_prepay_required ? 'pix' : 'na_barbearia';
    state.booking.clientName = state.booking.clientName || (state.client && state.client.name) || localStorage.getItem('ub_cli_name') || '';
    state.booking.clientPhone = state.booking.clientPhone || (state.client && state.client.phone) || localStorage.getItem('ub_cli_phone') || '';
    openModal('bookingModal');
    await loadSlotsAndRenderBooking();
    if (!(state.booking.slots || []).some((s) => s.available) && state.booking.nextDates?.[0]?.date) {
      state.booking.date = state.booking.nextDates[0].date;
      await loadSlotsAndRenderBooking();
    }
  }

  function formatBrPhone(val) {
    const fora = window.UBMundo.telefone(val); if (fora !== null) return fora;   // outro pais: aceita +DDI
    const d = String(val || '').replace(/\D/g, '').slice(0, 11);
    if (d.length <= 2) return d;
    if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  }

  function getSelectedServices() {
    return state.booking.serviceIds
      .map((id) => state.services.find((s) => s.id === id))
      .filter(Boolean);
  }

  function buildCancelPolicyText() {
    const s = state.shop || {};
    if (s.client_can_cancel === false) {
      return 'Cancelamentos online não estão habilitados por esta barbearia. Em caso de imprevisto, entre em contato diretamente pelo WhatsApp.';
    }
    const unit = s.cancel_deadline_unit || 'hours';
    const val = Number(s.cancel_deadline_value || s.cancel_notice_hours || 2);
    const deadlineTxt = unit === 'days'
      ? (val === 1 ? '1 dia' : `${val} dias`)
      : (unit === 'minutes' ? `${val} minutos` : (val === 1 ? '1 hora' : `${val} horas`));
    const baseMsg = `Cancelamentos deverão ser feitos com no máximo ${deadlineTxt} de antecedência.`;
    if (!s.cancel_fee_enabled) {
      return `${baseMsg} Não há cobrança de taxa de cancelamento.`;
    }
    if (s.cancel_fee_type === 'percent') {
      return `${baseMsg} Após isso, será cobrada uma taxa no valor de ${Number(s.cancel_fee_pct || 0)}% sobre o valor do serviço contratado.`;
    }
    return `${baseMsg} Após isso, será cobrada uma taxa fixa no valor de ${brl(s.cancel_fee_cents || 0)}.`;
  }

  async function refreshPrepayStatusForBooking() {
    if (!state.shop || isPreview) return;
    const phone = state.booking.clientPhone || (state.client && state.client.phone) || '';
    const email = (state.client && state.client.email) || '';
    const qp = new URLSearchParams({
      uid: String(state.shop.uid),
      phone,
      email,
      date: state.booking.date
    });
    const r = await api(`/api/public/client/prepay-status?${qp.toString()}`);
    if (r.ok) {
      state.booking.prepayStatus = r.data;
      if (r.data.must_prepay && state.booking.prepayMethod === 'na_barbearia') {
        if (state.shop.client_prepay_enabled) state.booking.prepayMethod = 'pix';
        else if (state.shop.client_card_enabled) state.booking.prepayMethod = 'cartao';
      }
    }
  }

  async function loadSlotsAndRenderBooking() {
    const svcs = getSelectedServices();
    const totalDur = svcs.reduce((acc, s) => acc + s.duration_min, 0) || 30;
    const qp = new URLSearchParams({
      uid: String(state.shop.uid),
      date: state.booking.date,
      barber_id: String(state.booking.barberId || 0),
      duration_min: String(totalDur)
    });
    const [r] = await Promise.all([
      api(`/api/public/slots?${qp.toString()}`),
      refreshPrepayStatusForBooking()
    ]);
    if (r.ok) {
      state.booking.slots = r.data.slots || [];
      state.booking.nextDates = r.data.next_available_dates || [];
    }
    renderBookingModal();
  }

  function renderBookingModal() {
    const svcs = getSelectedServices();
    const showPrices = state.shop.client_show_prices !== false;
    const totalCents = svcs.reduce((acc, s) => acc + s.price_cents, 0);
    const totalDur = svcs.reduce((acc, s) => acc + s.duration_min, 0);

    // Quick next 7 days pills
    const dayPills = [];
    const today = new Date();
    const weekNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    for (let i = 0; i < 7; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : window.UBMundo.diaCurto(ds, `${weekNames[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`);
      dayPills.push(`<button type="button" class="chip ${state.booking.date === ds ? 'active' : ''}" data-pick-date="${ds}">${label}</button>`);
    }

    const availSlots = state.booking.slots || [];
    const hasAnyFree = availSlots.some((sl) => sl.available);
    const minAdvMin = Number(state.shop?.min_advance_min ?? 30);
    const maxAdvDays = Number(state.shop?.max_advance_days ?? 365);
    const minDateStr = todayLocalStr(0);
    const maxDateStr = todayLocalStr(maxAdvDays);

    const body = $('bookingModalBody');
    body.innerHTML = `
      ${state.booking.conflictMsg ? `<div class="alert-box alert-warn">${esc(state.booking.conflictMsg)}</div>` : ''}

      <div class="selected-services-box">
        <div style="font-size:11.5px;color:#93a1b8;margin-bottom:6px;display:flex;justify-content:space-between;">
          <span>Serviços selecionados (${totalDur} min)</span>
          ${showPrices ? `<strong style="color:#10b981;">${brl(totalCents)}</strong>` : ''}
        </div>
        ${svcs.map((s) => `
          <div class="selected-svc-row">
            <span>${esc(s.name)} <small style="color:#93a1b8;">(${s.duration_min}m)</small></span>
            <div style="display:flex;align-items:center;gap:8px;">
              ${showPrices ? `<span style="color:#6ee7b7;font-weight:700;">${brl(s.price_cents)}</span>` : ''}
              ${svcs.length > 1 ? `<button type="button" class="link-btn muted" data-remove-svc="${s.id}">✕</button>` : ''}
            </div>
          </div>
        `).join('')}
        <div style="margin-top:6px;">
          <select id="addExtraServiceSelect" class="field-select" style="padding:7px 10px;font-size:12.5px;">
            <option value="">+ Adicionar outro serviço...</option>
            ${state.services.filter((s) => !state.booking.serviceIds.includes(s.id)).map((s) => `<option value="${s.id}">${esc(s.name)}${showPrices ? ` — ${brl(s.price_cents)}` : ''}</option>`).join('')}
          </select>
        </div>
      </div>

      ${state.shop.client_can_pick_barber !== false && state.barbers.length > 0 ? `
        <div class="field-group">
          <label class="field-label">Escolha seu Barbeiro</label>
          <div class="chips-row">
            <button type="button" class="chip ${state.booking.barberId === 0 ? 'active' : ''}" data-pick-barber="0">Qualquer disponível</button>
            ${state.barbers.map((b) => `<button type="button" class="chip ${state.booking.barberId === b.id ? 'active' : ''}" data-pick-barber="${b.id}" style="display:inline-flex;align-items:center;gap:6px;">${b.avatar_url ? `<img src="${esc(b.avatar_url)}" style="width:20px;height:20px;border-radius:50%;object-fit:cover;">` : ''}<span>${esc(b.name)}</span></button>`).join('')}
          </div>
        </div>
      ` : ''}

      <div class="field-group">
        <label class="field-label">Dia do atendimento</label>
        <div class="chips-row" style="margin-bottom:8px;">${dayPills.join('')}</div>
        <input type="date" id="bookingDateInput" class="field-input" value="${esc(state.booking.date)}" min="${minDateStr}" max="${maxDateStr}" />
      </div>

      <div class="field-group">
        <label class="field-label">Horários disponíveis em tempo real <small style="color:#93a1b8;font-weight:500;">(antecedência mín. ${minAdvMin} min)</small></label>
        ${hasAnyFree ? `
          <div class="slots-grid">
            ${availSlots.map((sl) => `
              <button type="button" class="slot-btn ${state.booking.scheduledAt === sl.scheduled_at ? 'selected' : ''}"
                ${sl.available ? `data-pick-slot="${esc(sl.scheduled_at)}"` : 'disabled'}>
                ${esc(sl.time)}
              </button>
            `).join('')}
          </div>
        ` : `
          <div class="alert-box alert-warn" style="margin-top:6px;">
            Sem horários livres nesta data.
            ${state.booking.nextDates.length ? `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
              ${state.booking.nextDates.slice(0, 4).map((nd) => `<button type="button" class="chip" data-pick-date="${nd.date}">${window.UBMundo.dia(nd.date)} (${nd.free_count} vagas)</button>`).join('')}
            </div>` : ''}
          </div>
        `}
      </div>

      <div class="field-group">
        <label class="field-label">Seu Nome *</label>
        <input type="text" id="bkClientName" class="field-input" placeholder="Ex: João Silva" value="${esc(state.booking.clientName)}" />
      </div>
      <div class="field-group">
        <label class="field-label">Seu WhatsApp / Telefone * (somente números)</label>
        <input type="tel" inputmode="numeric" id="bkClientPhone" class="field-input" placeholder="${window.UBMundo.pais().pais === 'BR' ? '(32) 99999-9999' : '+' + window.UBMundo.pais().ddi}" maxlength="20" value="${esc(formatBrPhone(state.booking.clientPhone))}" />
      </div>

      ${(() => {
        const ps = state.booking.prepayStatus;
        const mustPrepay = Boolean(ps ? ps.must_prepay : state.shop.client_prepay_required);
        const hasOnline = Boolean(state.shop.client_prepay_enabled || state.shop.client_card_enabled);
        const reasonTxt = ps && ps.must_prepay_reason === 'third_slot_rule'
          ? '3ª marcação no mesmo dia: pagamento antecipado obrigatório.'
          : (ps && ps.prepay_exempt
            ? '✓ Você está autorizado pela barbearia a agendar sem pagamento antecipado.'
            : (mustPrepay ? 'Pagamento antecipado obrigatório no ato da marcação.' : ''));
        return `
        <div class="field-group">
          ${hasOnline ? `
            <label class="field-label">Como prefere pagar?${mustPrepay ? ' <span style="color:#fde68a;">(Pagamento antecipado obrigatório)</span>' : ''}</label>
            <div class="chips-row">
              ${!mustPrepay ? `<button type="button" class="chip ${state.booking.prepayMethod === 'na_barbearia' ? 'active' : ''}" data-pick-pay="na_barbearia">Pagar na barbearia</button>` : ''}
              ${state.shop.client_prepay_enabled ? `<button type="button" class="chip ${state.booking.prepayMethod === 'pix' ? 'active' : ''}" data-pick-pay="pix">⚡ Pagar agora (Pix)</button>` : ''}
              ${state.shop.client_card_enabled ? `<button type="button" class="chip ${state.booking.prepayMethod === 'cartao' ? 'active' : ''}" data-pick-pay="cartao">💳 Pagar agora (Cartão)</button>` : ''}
            </div>
          ` : ''}
          ${reasonTxt ? `<div style="font-size:11.5px;color:${ps && ps.prepay_exempt ? '#6ee7b7' : '#fde68a'};margin-top:6px;">${esc(reasonTxt)}</div>` : ''}
          <div style="font-size:11px;color:#93a1b8;margin-top:6px;">
            * Política de cancelamento: ${esc(buildCancelPolicyText())}
          </div>
          ${state.shop.daily_booking_limit ? `<div style="font-size:11px;color:#93a1b8;margin-top:3px;">* Limite por dia: até ${state.shop.daily_booking_limit} agendamento(s) por cliente.${ps ? ` (${ps.bookings_on_date}/${ps.daily_limit} usado(s) nesta data)` : ''}</div>` : ''}
        </div>`;
      })()}

      <button type="button" class="btn-primary-full" id="btnConfirmBooking" ${!state.booking.scheduledAt ? 'disabled' : ''}>
        Confirmar Agendamento${state.booking.scheduledAt ? ` • ${state.booking.scheduledAt.slice(11, 16)}` : ''}
      </button>
    `;

    // Persist Nome & WhatsApp live on every keystroke + block letters in WhatsApp!
    const nameInp = $('bkClientName');
    const phoneInp = $('bkClientPhone');
    if (nameInp) {
      nameInp.addEventListener('input', () => {
        state.booking.clientName = nameInp.value;
        localStorage.setItem('ub_cli_name', nameInp.value);
      });
    }
    if (phoneInp) {
      phoneInp.addEventListener('input', () => {
        const formatted = formatBrPhone(phoneInp.value);
        phoneInp.value = formatted;
        state.booking.clientPhone = formatted;
        localStorage.setItem('ub_cli_phone', formatted);
        const dig = formatted.replace(/\D/g, '');
        if (dig.length >= 10) {
          clearTimeout(phoneInp._psT);
          phoneInp._psT = setTimeout(async () => {
            await refreshPrepayStatusForBooking();
            renderBookingModal();
          }, 350);
        }
      });
    }

    // Wire events
    body.querySelectorAll('[data-remove-svc]').forEach((b) => {
      b.onclick = () => {
        state.booking.serviceIds = state.booking.serviceIds.filter((id) => id !== Number(b.dataset.removeSvc));
        loadSlotsAndRenderBooking();
      };
    });
    const addSel = $('addExtraServiceSelect');
    if (addSel) {
      addSel.onchange = () => {
        const id = Number(addSel.value);
        if (id > 0 && !state.booking.serviceIds.includes(id)) {
          state.booking.serviceIds.push(id);
          loadSlotsAndRenderBooking();
        }
      };
    }
    body.querySelectorAll('[data-pick-barber]').forEach((b) => {
      b.onclick = () => { state.booking.barberId = Number(b.dataset.pickBarber); state.booking.scheduledAt = ''; loadSlotsAndRenderBooking(); };
    });
    body.querySelectorAll('[data-pick-date]').forEach((b) => {
      b.onclick = () => { state.booking.date = b.dataset.pickDate; state.booking.scheduledAt = ''; state.booking.conflictMsg = ''; loadSlotsAndRenderBooking(); };
    });
    const dateInp = $('bookingDateInput');
    if (dateInp) {
      dateInp.onchange = () => {
        if (!dateInp.value) return;
        const todayS = todayLocalStr(0);
        const maxS = todayLocalStr(Number(state.shop?.max_advance_days ?? 365));
        if (dateInp.value < todayS) {
          dateInp.value = todayS;
          state.booking.date = todayS;
          toast('Datas que já passaram não estão disponíveis para agendamento.');
        } else if (dateInp.value > maxS) {
          dateInp.value = maxS;
          state.booking.date = maxS;
          toast('Data ajustada para o limite máximo de antecedência.');
        } else {
          state.booking.date = dateInp.value;
        }
        state.booking.scheduledAt = '';
        state.booking.conflictMsg = '';
        loadSlotsAndRenderBooking();
      };
    }
    body.querySelectorAll('[data-pick-slot]').forEach((b) => {
      b.onclick = () => {
        state.booking.scheduledAt = b.dataset.pickSlot;
        state.booking.conflictMsg = '';
        renderBookingModal();
      };
    });
    body.querySelectorAll('[data-pick-pay]').forEach((b) => {
      b.onclick = () => { state.booking.prepayMethod = b.dataset.pickPay; renderBookingModal(); };
    });
    const confirmBtn = $('btnConfirmBooking');
    if (confirmBtn) confirmBtn.onclick = submitBooking;
  }

  function renderClientOfflineContactBannerV710() {
  const isOff = typeof navigator !== 'undefined' && navigator.onLine === false;
  let el = document.getElementById('agendarOfflineContactBanner');
  const btn = $('btnConfirmBooking');
  if (!isOff) {
    if (el) el.style.display = 'none';
    if (btn && state.booking?.scheduledAt) btn.disabled = false;
    return;
  }
  const phoneRaw = String(state?.shop?.owner_whatsapp || state?.shop?.phone || '').trim();
  const digits = phoneRaw.replace(/\D/g, '');
  const waDigits = digits.length >= 10 && digits.length <= 11 ? `55${digits}` : digits;
  const waMsg = encodeURIComponent(`Olá! A agenda online está offline no momento. Gostaria de verificar um horário disponível na ${state?.shop?.shop_name || 'barbearia'}.`);
  const waUrl = waDigits ? `https://wa.me/${waDigits}?text=${waMsg}` : '';
  if (!el) {
    el = document.createElement('div');
    el.id = 'agendarOfflineContactBanner';
    el.style.cssText = 'position:sticky;top:0;z-index:9500;padding:12px 16px;background:linear-gradient(90deg,#78350f,#92400e);color:#fef3c7;border-bottom:1.5px solid #f59e0b;text-align:center;font-size:0.86rem;line-height:1.45;';
    document.body.prepend(el);
  }
  el.style.display = 'block';
  el.innerHTML = `
    <div style="font-weight:800;margin-bottom:4px;">📡 Agenda online temporariamente offline</div>
    <div>Por favor, entre em contato diretamente pelo telefone${phoneRaw ? ` <strong>${esc(phoneRaw)}</strong>` : ''} ou WhatsApp para verificar horários disponíveis:</div>
    ${waUrl ? `<div style="margin-top:8px;"><a href="${esc(waUrl)}" target="_blank" rel="noopener" style="display:inline-block;padding:7px 14px;border-radius:999px;background:#16a34a;color:#fff;font-weight:800;text-decoration:none;">💬 Falar no WhatsApp agora</a></div>` : ''}
  `;
  if (btn) btn.disabled = true;
}
window.addEventListener('offline', renderClientOfflineContactBannerV710);
window.addEventListener('online', renderClientOfflineContactBannerV710);
setTimeout(renderClientOfflineContactBannerV710, 600);

async function submitBooking() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    renderClientOfflineContactBannerV710();
    return;
  }
    const name = ($('bkClientName')?.value || state.booking.clientName || '').trim();
    const phone = ($('bkClientPhone')?.value || state.booking.clientPhone || '').trim();
    const digits = phone.replace(/\D/g, '');
    if (name.length < 2 || digits.length < 10 || /^(\d)\1+$/.test(digits)) {
      toast('Informe seu nome completo e um WhatsApp/telefone válido (com DDD).');
      return;
    }
    const svcs = getSelectedServices();
    const confirmStep = await (window.ubDialog ? window.ubDialog.confirm : (m => Promise.resolve(true)))(`Deseja concluir seu agendamento?\n\nServiço: ${svcs.map((s) => s.name).join(' + ')}\nDia/Hora: ${brDateTime(state.booking.scheduledAt)}\nCliente: ${name} (${phone})`);
    if (!confirmStep) return;
    localStorage.setItem('ub_cli_name', name);
    localStorage.setItem('ub_cli_phone', phone);

    const btn = $('btnConfirmBooking');
    btn.disabled = true;
    btn.textContent = 'Confirmando horário...';

    const r = await api('/api/public/book', {
      method: 'POST',
      body: JSON.stringify({
        uid: state.shop.uid,
        service_ids: state.booking.serviceIds,
        barber_id: state.booking.barberId,
        scheduled_at: state.booking.scheduledAt,
        client_name: name,
        client_phone: phone,
        prepay_method: state.booking.prepayMethod
      })
    });

    if (r.status === 409 && r.data.code === 'SLOT_TAKEN') {
      // Real-time anti-conflict: central prominent alert + immediate slot refresh!
      state.booking.conflictMsg = '⚠️ Não foi possível fazer a marcação: esse horário acabou de ser ocupado por outra pessoa! Escolha outro horário ou dia abaixo.';
      state.booking.scheduledAt = '';
      toast('Horário já ocupado! Escolha outro horário disponível.');
      await loadSlotsAndRenderBooking();
      const bodyEl = $('bookingModalBody');
      if (bodyEl) bodyEl.scrollTop = 0;
      return;
    }

    if (!r.ok) {
      toast(r.data.error || 'Não foi possível concluir o agendamento.');
      btn.disabled = false;
      btn.textContent = 'Confirmar Agendamento';
      return;
    }

    renderBookingSuccess(r.data);
  }

  function renderBookingSuccess(res) {
    const a = res.appointment;
    const pix = res.pix;
    saveLocalClientBooking({ ...a, key: res.booking_key });
    renderMyUpcomingBookings();
    $('bookingModalTitle').textContent = 'Agendamento Confirmado!';
    $('bookingModalBody').innerHTML = `
      <div class="alert-box alert-ok">
        <strong>Tudo certo, ${esc(a.client_name)}!</strong><br/>
        ${esc(a.services.map((x) => x.name).join(' + '))} com <strong>${esc(a.barber_name)}</strong><br/>
        Dia <strong>${esc(window.UBMundo.dia(a.scheduled_at.slice(0, 10)))}</strong> às <strong>${esc(a.scheduled_at.slice(11, 16))}</strong>
      </div>

      ${pix ? `
        <div style="text-align:center;margin-bottom:14px;">
          <div id="pixVerifyBadge" class="alert-box alert-warn" style="margin-bottom:8px;font-size:12px;">
            ⏳ <strong>Verificação de Pagamento Pendente:</strong> realize o Pix abaixo e clique em <em>"Enviar Comprovante / Já paguei o Pix"</em> para confirmar o recebimento junto à barbearia.
          </div>
          <div style="font-size:13px;font-weight:700;margin-bottom:4px;">Pagamento via Pix (${brl(pix.amount_cents)})</div>
          <div style="font-size:11.5px;color:#fde68a;margin-bottom:4px;">⏱ Efetue o pagamento em até <strong>15 minutos</strong> para garantir sua vaga.</div>
          <div style="font-size:11.5px;color:#93a1b8;margin-bottom:8px;">Direto para a conta de ${esc(pix.recipient)}</div>
          <div class="pix-qr-box">${pix.qr_svg}</div>
          <button type="button" class="btn-secondary-full" id="btnCopyPixCode">Copiar código Pix (Copia e Cola)</button>
          <div style="margin:10px 0;text-align:left;background:rgba(255,255,255,0.04);border:1px dashed rgba(16,185,129,0.45);border-radius:12px;padding:10px;">
            <label style="font-size:12px;font-weight:700;color:#6ee7b7;display:block;margin-bottom:6px;">📎 Anexar Comprovante Pix (vai direto para a barbearia)</label>
            <input type="file" id="pixReceiptFile" accept="image/*" style="width:100%;font-size:12px;color:#cbd5e1;" />
            <div id="pixReceiptStatus" style="font-size:11px;color:#93a1b8;margin-top:4px;">Opcional: envie o print do comprovante para validação imediata do barbeiro.</div>
          </div>
          <button type="button" class="btn-primary-full" id="btnMarkPixPaid">Enviar Comprovante / Já paguei o Pix ✓</button>
          <div style="font-size:11px;color:#93a1b8;margin-top:8px;">
            * Em caso de cancelamento após pagamento antecipado, o reembolso é conferido diretamente na barbearia para sua segurança.
          </div>
        </div>
      ` : ''}

      ${state.booking.prepayMethod === 'cartao' && state.shop.card_checkout_url ? `
        <div style="text-align:center;margin-bottom:14px;background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.35);border-radius:12px;padding:12px;">
          <div style="font-size:13px;font-weight:700;margin-bottom:4px;">💳 Pagamento por Cartão (${esc(state.shop.card_gateway_provider || 'Operadora')})</div>
          <div style="font-size:11.5px;color:#93a1b8;margin-bottom:10px;">Ambiente seguro direto da operadora cadastrada pela barbearia.</div>
          <a href="${esc(state.shop.card_checkout_url)}" target="_blank" rel="noopener" class="btn-primary-full" style="display:block;text-align:center;text-decoration:none;">Abrir Checkout de Cartão ↗</a>
        </div>
      ` : ''}

      ${res.whatsapp_shop_url ? `<a href="${esc(res.whatsapp_shop_url)}" target="_blank" rel="noopener" class="btn-primary-full" style="display:block;text-align:center;text-decoration:none;">Enviar confirmação no WhatsApp</a>` : ''}

      ${!state.client ? `
        <div class="alert-box" style="margin-top:12px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);">
          <strong>Deseja salvar suas informações</strong> para agilizar com 1 clique na próxima marcação?
          <button type="button" class="btn-secondary-full" id="btnQuickSaveAccount">Salvar com E-mail e Senha (ou Google)</button>
        </div>
      ` : ''}

      <button type="button" class="btn-secondary-full" data-close-modal="bookingModal">Fechar</button>
    `;

    if (pix) {
      let receiptImgData = '';
      const fileInp = $('pixReceiptFile');
      if (fileInp) {
        fileInp.onchange = () => {
          const f = fileInp.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              const canvas = document.createElement('canvas');
              const maxSide = 720;
              const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
              canvas.width = Math.round(img.width * scale);
              canvas.height = Math.round(img.height * scale);
              canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
              receiptImgData = canvas.toDataURL('image/jpeg', 0.72);
              $('pixReceiptStatus').innerHTML = '<span style="color:#6ee7b7;">✓ Comprovante pronto para envio! Clique no botão abaixo.</span>';
            };
            img.src = String(reader.result || '');
          };
          reader.readAsDataURL(f);
        };
      }
      $('btnCopyPixCode').onclick = () => {
        navigator.clipboard?.writeText(pix.br_code).then(() => toast('Código Pix copiado!')).catch(() => toast('Copie o QR Code acima.'));
      };
      $('btnMarkPixPaid').onclick = async () => {
        const cr = await api(`/api/public/book/${a.id}/confirm-pix`, { method: 'POST', body: JSON.stringify({ receipt_img: receiptImgData, booking_key: bookingKey(a.id) }) });
        if (cr.ok) {
          toast(cr.data.has_receipt_img ? 'Comprovante enviado à barbearia!' : 'Aviso de pagamento enviado!');
          const vb = $('pixVerifyBadge');
          if (vb) {
            vb.className = 'alert-box alert-ok';
            vb.innerHTML = '✅ <strong>Aviso enviado.</strong> A barbearia vai conferir o Pix na conta dela. Seu horário continua marcado.';
          }
          $('btnMarkPixPaid').textContent = 'Aviso enviado ✓';
          $('btnMarkPixPaid').disabled = true;
        } else toast(cr.data.error || 'Não foi possível enviar agora. Tente de novo.');
      };
    }
    const saveBtn = $('btnQuickSaveAccount');
    if (saveBtn) {
      saveBtn.onclick = () => {
        closeModal('bookingModal');
        openAuthModal('register', { name: a.client_name, phone: a.client_phone });
      };
    }
    $('bookingModalBody').querySelectorAll('[data-close-modal]').forEach((el) => {
      el.onclick = () => closeModal(el.dataset.closeModal);
    });
    loadClientSession();
  }

  // --- Client Auth, Google Quick Login, Password Recovery & History ---
  function openAuthModal(mode = 'login', prefill = {}) {
    openModal('authModal');
    const title = $('authModalTitle');
    const body = $('authModalBody');

    if (mode === 'google') {
      closeModal('authModal');
      location.href = `/api/auth/google/start?client_return=${encodeURIComponent(location.pathname + location.search)}`;
      return;
    }

    if (mode === 'login') {
      title.textContent = 'Entrar na sua Conta';
      body.innerHTML = `
        <div class="field-group"><label class="field-label">E-mail</label><input type="email" id="lEmail" class="field-input" placeholder="seu@email.com" /></div>
        <div class="field-group"><label class="field-label">Senha</label><input type="password" id="lPwd" class="field-input" placeholder="Sua senha" /></div>
        <button type="button" class="btn-primary-full" id="btnSubmitLogin">Entrar</button>
        <div class="quick-sublinks" style="margin-top:12px;">
          <button type="button" class="link-btn" id="lnkGoRegister">Criar cadastro rápido</button>
          <button type="button" class="link-btn muted" id="lnkGoRecover">Esqueci minha senha</button>
        </div>
      `;
      $('btnSubmitLogin').onclick = async () => {
        const r = await api('/api/public/client/login', { method: 'POST', body: JSON.stringify({ email: $('lEmail').value, password: $('lPwd').value }) });
        if (r.data.needs_code) return openAuthModal('code', { email: r.data.email, password: $('lPwd').value, wait: 0 });
        if (!r.ok) return toast(r.data.error || 'E-mail ou senha inválidos.');
        toast('Bem-vindo de volta!');
        closeModal('authModal');
        await loadClientSession();
      };
      $('lnkGoRegister').onclick = () => openAuthModal('register');
      $('lnkGoRecover').onclick = () => openAuthModal('recover');
      return;
    }

    if (mode === 'register') {
      title.textContent = 'Cadastro Rápido (Opcional)';
      body.innerHTML = `
        <p style="font-size:12.5px;color:#93a1b8;margin-bottom:12px;">Preencha apenas uma vez para que nas próximas vezes sua marcação seja automática com 1 clique.</p>
        <div class="field-group"><label class="field-label">Nome *</label><input type="text" id="rName" class="field-input" value="${esc(prefill.name || '')}" /></div>
        <div class="field-group"><label class="field-label">WhatsApp / Telefone *</label><input type="tel" id="rPhone" class="field-input" value="${esc(prefill.phone || '')}" /></div>
        <div class="field-group"><label class="field-label">E-mail *</label><input type="email" id="rEmail" class="field-input" /></div>
        <div class="field-group"><label class="field-label">Senha (mín. 6 caracteres) *</label><input type="password" id="rPwd" class="field-input" /></div>
        <div class="field-group"><label class="field-label">2º Telefone (opcional)</label><input type="tel" id="rPhone2" class="field-input" /></div>
        <div class="field-group"><label class="field-label">Data de Nascimento (opcional — aniversário)</label><input type="date" id="rBday" class="field-input" /></div>
        <button type="button" class="btn-primary-full" id="btnSubmitRegister">Salvar e Conectar</button>
        <div class="quick-sublinks" style="margin-top:10px;">
          <button type="button" class="link-btn" id="lnkBackLogin">Já tenho conta</button>
        </div>
      `;
      $('btnSubmitRegister').onclick = async () => {
        const r = await api('/api/public/client/register', {
          method: 'POST',
          body: JSON.stringify({ name: $('rName').value, phone: $('rPhone').value, email: $('rEmail').value, password: $('rPwd').value, phone2: $('rPhone2').value, birthday: $('rBday').value })
        });
        if (!r.ok) return toast(r.data.error || 'Erro ao cadastrar.');
        if (r.data.needs_code) return openAuthModal('code', { email: r.data.email, password: $('rPwd').value, wait: r.data.wait_seconds, again: { name: $('rName').value, phone: $('rPhone').value, phone2: $('rPhone2').value, birthday: $('rBday').value } });
        toast('Cadastro salvo! Seus próximos agendamentos serão em 1 clique.');
        closeModal('authModal');
        await loadClientSession();
      };
      $('lnkBackLogin').onclick = () => openAuthModal('login');
      return;
    }

    if (mode === 'code') {
      title.textContent = 'Verifique seu e-mail';
      body.innerHTML = `
        <p style="font-size:13px;margin-bottom:12px;">Enviamos um código para <strong>${esc(prefill.email)}</strong>. Olhe também a pasta de Spam.</p>
        <div class="field-group"><label class="field-label" for="vCode">Código</label><input type="text" id="vCode" class="field-input" inputmode="numeric" maxlength="6" autocomplete="one-time-code" /></div>
        <button type="button" class="btn-primary-full" id="btnVerify">Confirmar</button>
        <div class="quick-sublinks" style="margin-top:10px;"><button type="button" class="link-btn" id="btnVerifyAgain">Não chegou? Reenviar código</button></div>`;
      $('btnVerify').onclick = async () => {
        const r = await api('/api/public/client/verify', { method: 'POST', body: JSON.stringify({ email: prefill.email, code: $('vCode').value, password: prefill.password }) });
        if (!r.ok) return toast(r.data.error || 'Código incorreto.');
        toast('E-mail confirmado!');
        closeModal('authModal');
        await loadClientSession();
      };
      $('btnVerifyAgain').onclick = async () => {
        if (!prefill.again) return openAuthModal('register');
        const r = await api('/api/public/client/register', { method: 'POST', body: JSON.stringify({ ...prefill.again, email: prefill.email, password: prefill.password }) });
        toast(!r.ok ? r.data.error : r.data.wait_seconds < 60 ? `Já enviamos. Aguarde ${r.data.wait_seconds} segundos para pedir de novo.` : 'Código enviado de novo.');
      };
      $('vCode').focus();
      return;
    }

    if (mode === 'access') {
      title.textContent = 'Código da barbearia';
      body.innerHTML = `
        <p style="font-size:13px;margin-bottom:12px;">Digite o código que a barbearia enviou para você. Se perdeu, peça outro para ela.</p>
        <div class="field-group"><label class="field-label" for="aCode">Seu código</label><input type="text" id="aCode" class="field-input" maxlength="9" autocomplete="off" placeholder="ABCD-2345" style="text-transform:uppercase;" /></div>
        <button type="button" class="btn-primary-full" id="btnAccess">Entrar</button>`;
      $('btnAccess').onclick = async () => { if (await enterWithShopCode($('aCode').value)) closeModal('authModal'); };
      $('aCode').focus();
      return;
    }

    if (mode === 'recover') {
      title.textContent = 'Recuperar Senha';
      body.innerHTML = `
        <p style="font-size:12.5px;color:#93a1b8;margin-bottom:12px;">Informe o e-mail cadastrado para receber o código de 6 dígitos e redefinir sua senha.</p>
        <div class="field-group"><label class="field-label">E-mail cadastrado</label><input type="email" id="recEmail" class="field-input" placeholder="seu@email.com" /></div>
        <button type="button" class="btn-primary-full" id="btnSendRecover">Enviar código de recuperação</button>
        <div id="recStep2" style="display:none;margin-top:14px;border-top:1px solid rgba(255,255,255,0.1);padding-top:12px;">
          <div id="recCodeHint" class="alert-box alert-ok"></div>
          <div class="field-group"><label class="field-label">Código de 6 dígitos</label><input type="text" id="recCode" class="field-input" maxlength="6" /></div>
          <div class="field-group"><label class="field-label">Nova Senha (6+ caracteres)</label><input type="password" id="recNewPwd" class="field-input" /></div>
          <button type="button" class="btn-primary-full" id="btnConfirmRecover">Redefinir Senha e Entrar</button>
        </div>
      `;
      $('btnSendRecover').onclick = async () => {
        const r = await api('/api/public/client/recover/request', { method: 'POST', body: JSON.stringify({ email: $('recEmail').value }) });
        if (!r.ok) return toast(r.data.error || 'E-mail não encontrado.');
        $('recStep2').style.display = 'block';
        $('recCodeHint').textContent = r.data.message;
      };
      $('btnConfirmRecover').onclick = async () => {
        const r = await api('/api/public/client/recover/confirm', {
          method: 'POST',
          body: JSON.stringify({ email: $('recEmail').value, code: $('recCode').value, new_password: $('recNewPwd').value })
        });
        if (!r.ok) return toast(r.data.error || 'Código inválido.');
        toast('Senha redefinida com sucesso!');
        closeModal('authModal');
        await loadClientSession();
      };
      return;
    }

    if (mode === 'profile' && state.client) {
      title.textContent = 'Meus Dados';
      const c = state.client;
      body.innerHTML = `
        <div class="field-group"><label class="field-label">Nome</label><input type="text" id="pName" class="field-input" value="${esc(c.name)}" /></div>
        <div class="field-group"><label class="field-label">WhatsApp / Telefone</label><input type="tel" id="pPhone" class="field-input" value="${esc(c.phone || '')}" /></div>
        <div class="field-group"><label class="field-label">2º Telefone (opcional)</label><input type="tel" id="pPhone2" class="field-input" value="${esc(c.phone2 || '')}" /></div>
        <div class="field-group"><label class="field-label">Data de Nascimento (opcional)</label><input type="date" id="pBday" class="field-input" value="${esc(c.birthday || '')}" /></div>
        <button type="button" class="btn-primary-full" id="btnSaveProfile">Salvar Alterações</button>
      `;
      $('btnSaveProfile').onclick = async () => {
        const r = await api('/api/public/client/profile', {
          method: 'PUT',
          body: JSON.stringify({ name: $('pName').value, phone: $('pPhone').value, phone2: $('pPhone2').value, birthday: $('pBday').value })
        });
        if (!r.ok) return toast(r.data.error || 'Erro ao salvar.');
        toast('Dados atualizados!');
        closeModal('authModal');
        await loadClientSession();
      };
      return;
    }

    if (mode === 'history') {
      title.textContent = 'Meus Agendamentos';
      if (!state.history.length) {
        body.innerHTML = `<p style="font-size:13px;color:#93a1b8;text-align:center;padding:18px 0;">Você ainda não tem agendamentos registrados nesta barbearia.</p>`;
        return;
      }
      body.innerHTML = state.history.map((h) => `
        <div class="selected-services-box" style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${esc(h.service_name)}</strong>
            <span style="font-size:11px;color:${h.status === 'cancelado' ? '#f87171' : '#6ee7b7'};text-transform:uppercase;font-weight:700;">${esc(h.status)}</span>
          </div>
          <div style="font-size:12px;color:#93a1b8;margin:4px 0;">
            ${esc(brDateTime(h.scheduled_at))} • ${esc(h.barber_name)}
            ${h.prepay_status === 'pago_pix' ? ' • <span style="color:#6ee7b7;">Pago Pix</span>' : h.prepay_status === 'pix_informado' ? ' • Pix informado, em conferência' : ''}
          </div>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button type="button" class="icon-action-btn" data-repeat-hist="${h.service_id}" data-repeat-barber="${h.barber_id}">Repetir (${brl(h.current_price_cents)})</button>
            ${h.status === 'agendado' && state.shop?.client_can_cancel !== false ? `<button type="button" class="icon-action-btn" style="border-color:rgba(239,68,68,0.4);color:#fca5a5;background:rgba(239,68,68,0.1);" data-cancel-hist="${h.id}">Cancelar</button>` : ''}
          </div>
        </div>
      `).join('');
      body.querySelectorAll('[data-repeat-hist]').forEach((b) => {
        b.onclick = () => { closeModal('authModal'); openBookingFlow([Number(b.dataset.repeatHist)], Number(b.dataset.repeatBarber)); };
      });
      body.querySelectorAll('[data-cancel-hist]').forEach((b) => {
        b.onclick = async () => {
          const r = await api(`/api/public/book/${Number(b.dataset.cancelHist)}/cancel`, { method: 'POST', body: JSON.stringify({ booking_key: bookingKey(b.dataset.cancelHist) }) });
          if (!r.ok) return toast(r.data.error || 'Erro ao cancelar.');
          if (r.data.refund_notice) {
            await (window.ubDialog ? window.ubDialog.alert(r.data.message) : Promise.resolve(toast(r.data.message)));
          } else {
            toast(r.data.message);
          }
          await loadClientSession();
          openAuthModal('history');
        };
      });
    }
  }

  // Link or code sent by the shop: it opens this shop only.
  async function enterWithShopCode(code) {
    const r = await api('/api/public/client/access', { method: 'POST', body: JSON.stringify({ code }) });
    if (!r.ok) { toast(r.data.error || 'Código não encontrado.'); return false; }
    if (state.shop && Number(r.data.uid) !== Number(state.shop.uid)) { location.href = `/agendar/${encodeURIComponent(r.data.slug)}`; return true; }
    await loadClientSession();
    toast(`Olá, ${r.data.name}!`);
    return true;
  }

  async function loadClientSession() {
    if (isPreview) return;
    const qp = new URLSearchParams();
    if (shopUid) qp.set('uid', shopUid);
    if (shopSlug) qp.set('slug', shopSlug);
    let r = await api(`/api/public/client/me?${qp.toString()}`);
    if (r.ok && r.data.authenticated) {
      const pending = loadLocalClientBookings().filter((x) => x.key && !(r.data.history || []).some((h) => Number(h.id) === Number(x.id)));
      if (pending.length) {
        const c = await api('/api/public/client/claim', { method: 'POST', body: JSON.stringify({ bookings: pending.map((x) => ({ id: x.id, key: x.key })) }) });
        if (c.ok && c.data.claimed) r = await api(`/api/public/client/me?${qp.toString()}`);
      }
      state.client = r.data.account;
      state.history = r.data.history || [];
    } else {
      state.client = null;
      state.history = [];
    }
    renderClientAccess();
    renderMyUpcomingBookings();
  }

  // --- Client-Only Upcoming Bookings + Sound Alarm (60min & 30min before appointment) ---
  function getLocalBookingsKey() {
    return `ub_my_bookings_${state.shop?.uid || 0}`;
  }

  function loadLocalClientBookings() {
    try {
      const raw = JSON.parse(localStorage.getItem(getLocalBookingsKey()) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  function bookingKey(id) {
    return loadLocalClientBookings().find((x) => Number(x.id) === Number(id))?.key || '';
  }

  function saveLocalClientBooking(appt) {
    if (!appt || !appt.id || !appt.scheduled_at) return;
    const list = loadLocalClientBookings().filter((x) => x.id !== appt.id);
    list.push({
      id: appt.id,
      scheduled_at: appt.scheduled_at,
      status: appt.status || 'agendado',
      service_name: Array.isArray(appt.services) ? appt.services.map((s) => s.name).join(' + ') : (appt.service_name || 'Atendimento'),
      barber_name: appt.barber_name || 'Barbeiro',
      client_name: appt.client_name || '',
      key: appt.key || ''
    });
    localStorage.setItem(getLocalBookingsKey(), JSON.stringify(list.slice(-15)));
  }

  function getMergedUpcomingClientBookings() {
    const byId = new Map();
    const nowMs = Date.now();
    const add = (item) => {
      if (!item || !item.scheduled_at) return;
      const st = String(item.status || 'agendado').toLowerCase();
      if (st === 'cancelado' || st === 'concluido') return;
      const ms = Date.parse(item.scheduled_at);
      if (!Number.isFinite(ms) || ms < nowMs - 30 * 60000) return;
      byId.set(Number(item.id), {
        id: Number(item.id),
        scheduled_at: item.scheduled_at,
        status: st,
        service_name: item.service_name || 'Atendimento',
        barber_name: item.barber_name || 'Barbeiro'
      });
    };
    loadLocalClientBookings().forEach(add);
    (state.history || []).forEach(add);
    return Array.from(byId.values()).sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
  }

  let _audioCtx = null;
  function playReminderBeep(urgent = false) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!_audioCtx) _audioCtx = new Ctx();
      if (_audioCtx.state === 'suspended') _audioCtx.resume().catch(() => {});
      const notes = urgent ? [880, 1046, 880, 1174] : [660, 880];
      notes.forEach((freq, idx) => {
        const osc = _audioCtx.createOscillator();
        const gain = _audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = _audioCtx.currentTime + idx * 0.22;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.19);
        osc.connect(gain);
        gain.connect(_audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.2);
      });
    } catch {}
  }

  function updateAlarmBtnUI() {
    const btn = $('btnEnableAlarm');
    if (!btn) return;
    btn.textContent = state.alarmEnabled ? '🔔 Alarme Ativo (Testar)' : '🔕 Ativar Alarme';
  }

  function renderMyUpcomingBookings() {
    const sec = $('myUpcomingSection');
    const list = $('myUpcomingList');
    if (!sec || !list || isPreview) return;
    const upcoming = getMergedUpcomingClientBookings();
    if (!upcoming.length) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    updateAlarmBtnUI();
    list.innerHTML = upcoming.map((u) => {
      const dt = window.UBMundo.dia(u.scheduled_at.slice(0, 10));
      const hm = u.scheduled_at.slice(11, 16);
      const minsLeft = Math.round((Date.parse(u.scheduled_at) - Date.now()) / 60000);
      let badgeTxt = `${dt} às ${hm}`;
      if (minsLeft > 0 && minsLeft <= 60) badgeTxt = `Em ${minsLeft} min (${hm})`;
      else if (minsLeft <= 0) badgeTxt = `Agora (${hm})`;
      return `
        <article class="service-card" style="padding:10px 12px;">
          <div class="service-info">
            <div class="service-name">${esc(u.service_name)}</div>
            <div class="service-duration">📅 ${esc(dt)} às <strong>${esc(hm)}</strong> · ${esc(u.barber_name)}</div>
          </div>
          <span class="no-app-pill" style="font-size:11px;white-space:nowrap;">${esc(badgeTxt)}</span>
        </article>
      `;
    }).join('');
    checkClientAppointmentAlarms();
  }

  function checkClientAppointmentAlarms() {
    const banner = $('clientAlarmBanner');
    const upcoming = getMergedUpcomingClientBookings();
    if (!upcoming.length) {
      if (banner) banner.style.display = 'none';
      return;
    }
    const shopName = state.shop?.shop_name || 'a barbearia';
    let activeBannerMsg = '';
    const alertedMap = (() => {
      try { return JSON.parse(localStorage.getItem('ub_cli_alarm_fired') || '{}'); } catch { return {}; }
    })();
    let dirty = false;

    for (const u of upcoming) {
      const minsLeft = Math.round((Date.parse(u.scheduled_at) - Date.now()) / 60000);
      const hm = u.scheduled_at.slice(11, 16);
      if (minsLeft > 0 && minsLeft <= 30) {
        activeBannerMsg = `⏰ Está chegando a sua vez! Você tem cerca de ${minsLeft} minuto(s) para chegar à ${shopName} (${u.service_name} às ${hm}).`;
        const key30 = `${u.id}_30`;
        if (state.alarmEnabled && !alertedMap[key30]) {
          alertedMap[key30] = Date.now();
          dirty = true;
          playReminderBeep(true);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try { new Notification(`⏰ Está chegando a sua vez — ${shopName}`, { body: `Faltam ${minsLeft} min para ${u.service_name} às ${hm}.` }); } catch {}
          }
        }
        break;
      } else if (minsLeft > 30 && minsLeft <= 60) {
        activeBannerMsg = `🔔 Lembrete: falta cerca de ${minsLeft} min para o seu atendimento de ${u.service_name} às ${hm} na ${shopName}.`;
        const key60 = `${u.id}_60`;
        if (state.alarmEnabled && !alertedMap[key60]) {
          alertedMap[key60] = Date.now();
          dirty = true;
          playReminderBeep(false);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try { new Notification(`🔔 Lembrete — ${shopName}`, { body: `Faltam ${minsLeft} min para ${u.service_name} às ${hm}.` }); } catch {}
          }
        }
        break;
      }
    }

    if (dirty) localStorage.setItem('ub_cli_alarm_fired', JSON.stringify(alertedMap));
    if (banner) {
      if (activeBannerMsg) {
        banner.textContent = activeBannerMsg;
        banner.style.display = 'block';
      } else {
        banner.style.display = 'none';
      }
    }
  }

  async function init() {
    const qp = new URLSearchParams();
    if (shopUid) qp.set('uid', shopUid);
    if (shopSlug) qp.set('slug', shopSlug);
    const r = await api(`/api/public/shop?${qp.toString()}`);
    if (!r.ok) {
      $('shopName').textContent = 'UltraBarber — Link não encontrado';
      if ($('amenitiesSection')) $('amenitiesSection').style.display = 'none';
      if ($('servicesList')) $('servicesList').innerHTML = '<div style="text-align:center;color:#93a1b8;padding:18px 10px;font-size:13px;">Peça à barbearia o link atualizado de agendamento ou acesse a página principal do UltraBarber.</div>';
      if ($('quickAccessCard')) $('quickAccessCard').style.display = 'none';
      if ($('shopFooterCard')) $('shopFooterCard').style.display = 'none';
      return;
    }
    state.shop = r.data.shop; window.UBMundo.loja(state.shop.owner_whatsapp, state.shop.phone);
    state.services = r.data.services || [];
    state.products = r.data.products || [];
    state.reviews = r.data.reviews || {};
    state.barbers = r.data.barbers || [];
    state.units = r.data.units || [];
    renderShopHeader();
    renderAmenities();
    renderServices();
    renderProducts();
    renderReviewsTicker();
    bindAmenitiesInteraction();
    await loadClientSession();
    $('btnOpenShopCode')?.addEventListener('click', () => openAuthModal('access'));
    const sentCode = new URLSearchParams(location.search).get('acesso');
    if (sentCode) {
      history.replaceState({}, '', location.pathname); // the code does not stay in the address bar
      await enterWithShopCode(sentCode);
    }

    const alarmBtn = $('btnEnableAlarm');
    if (alarmBtn) {
      updateAlarmBtnUI();
      alarmBtn.addEventListener('click', async () => {
        state.alarmEnabled = true;
        localStorage.setItem('ub_cli_alarm_enabled', '1');
        updateAlarmBtnUI();
        playReminderBeep(false);
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          try { await Notification.requestPermission(); } catch {}
        }
        toast('🔔 Alarme ativado! Avisaremos com som 1 hora e 30 minutos antes do seu horário.');
      });
    }
    if (!state.alarmTimer && !isPreview) {
      state.alarmTimer = setInterval(() => {
        renderMyUpcomingBookings();
      }, 20000);
    }

    // Search input live filter
    $('serviceSearchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value || '';
      renderServices();
    });

    if (urlParams.get('google_erro')) toast('Não deu para entrar com o Google. Tente de novo ou use e-mail e senha.');
    // Quick access buttons
    $('btnGoogleQuick').onclick = () => isPreview ? toast('Prévia ao vivo') : openAuthModal('google');
    $('btnOpenEmailLogin').onclick = () => isPreview ? toast('Prévia ao vivo') : openAuthModal('login');
    $('btnOpenProfile').onclick = () => openAuthModal('profile');
    $('btnOpenHistory').onclick = () => openAuthModal('history');
    $('btnClientLogout').onclick = async () => {
      await api('/api/public/client/logout', { method: 'POST' });
      state.client = null;
      state.history = [];
      renderClientAccess();
      toast('Você saiu da conta.');
    };

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => { if (e.target === bd) bd.classList.remove('open'); });
    });

    // Live Preview postMessage receiver from Owner Panel
    if (isPreview) {
      window.addEventListener('message', (ev) => {
        if (ev.origin !== window.location.origin) return;
        const msg = ev.data || {};
        if (msg.type === 'UB_LIVE_PREVIEW' && msg.shop) {
          state.shop = { ...state.shop, ...msg.shop };
          if (Array.isArray(msg.services)) state.services = msg.services;
          renderShopHeader();
          renderAmenities();
          renderServices();
        }
      });
    }
  }

    // v7.0.0: Client Cancel-Request Notification (beep + vibrate + Sim/Não + refund proof) & Post-Service Star Rating
    const _v70NotifiedCancelIds = new Set();
    function playV70Ping() {
      try { if (navigator.vibrate) navigator.vibrate([220, 100, 220]); } catch {}
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.value = 0.14;
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start();
        setTimeout(() => { osc.stop(); ctx.close().catch(() => {}); }, 260);
      } catch {}
    }
    function renderV70ClientActions() {
      const list = state.history || [];
      if (!list.length) return;
      let host = document.getElementById('v70ClientActionsHost');
      if (!host) {
        host = document.createElement('section');
        host.id = 'v70ClientActionsHost';
        host.style.cssText = 'margin:10px 0;';
        const shell = document.querySelector('.app-shell');
        const footer = document.getElementById('shopFooterCard');
        if (shell && footer) shell.insertBefore(host, footer);
        else if (shell) shell.appendChild(host);
      }
      const pendingCancelReqs = list.filter((a) => a.cancel_requested_at && !a.client_declined_cancel && a.status !== 'cancelado' && a.status !== 'concluido');
      const completedItems = list.filter((a) => a.status === 'concluido').slice(0, 5);
      let html = '';
      for (const a of pendingCancelReqs) {
        if (!_v70NotifiedCancelIds.has(a.id)) {
          _v70NotifiedCancelIds.add(a.id);
          playV70Ping();
        }
        const shopPhone = (state.shop && (state.shop.owner_whatsapp || state.shop.phone)) || '';
        const isPrepaid = ['pago_pix', 'pix_informado'].includes(a.prepay_status);
        html += `<div style="background:rgba(245,158,11,0.16);border:1.5px solid #f59e0b;border-radius:14px;padding:13px;margin-bottom:10px;">
          <div style="font-weight:800;color:#fde68a;margin-bottom:5px;">📢 Solicitação da Barbearia (${esc(brDateTime(a.scheduled_at))})</div>
          <div style="font-size:13px;line-height:1.45;color:#f8fafc;margin-bottom:8px;">${esc(a.cancel_request_reason || 'A barbearia solicitou o cancelamento deste horário por motivo de força maior.')}</div>
          ${isPrepaid ? `<div style="font-size:12px;color:#6ee7b7;background:rgba(16,185,129,0.14);border-radius:8px;padding:7px 9px;margin-bottom:8px;">💳 <strong>Pagamento antecipado:</strong> guarde seu comprovante como garantia de estorno. Contato da barbearia: <strong>${esc(shopPhone || 'veja no rodapé')}</strong>.</div>` : ''}
          <div style="font-weight:700;font-size:13px;margin-bottom:7px;">Deseja cancelar o serviço?</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="icon-action-btn" data-v70-resp-cancel="${a.id}" data-v70-accept="1" style="background:#065f46;border-color:#10b981;color:#fff;font-weight:800;">✓ Sim, cancelar sem taxa</button>
            <button type="button" class="icon-action-btn" data-v70-resp-cancel="${a.id}" data-v70-accept="0">✕ Não, manter marcação</button>
          </div>
        </div>`;
      }
      for (const a of completedItems) {
        if (a.client_rating) {
          html += `<div style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.35);border-radius:12px;padding:11px;margin-bottom:8px;">
            <div style="font-weight:700;font-size:13px;color:#6ee7b7;">✅ Sua avaliação · ${esc(a.service_name || 'Serviço')} (${esc(String(a.scheduled_at || '').slice(0, 10))})</div>
            <div style="font-size:15px;margin:4px 0;">${'⭐'.repeat(Number(a.client_rating))} <small style="color:#cbd5e1;">(${a.client_confirmed_executed === 0 ? 'Não executado' : 'Serviço executado'})</small></div>
            ${a.client_review_comment ? `<div style="font-size:12.5px;color:#e2e8f0;font-style:italic;">"${esc(a.client_review_comment)}"</div>` : ''}
          </div>`;
        } else {
          html += `<div style="background:rgba(15,23,42,0.75);border:1px solid rgba(250,204,21,0.4);border-radius:12px;padding:12px;margin-bottom:8px;" data-v70-rate-card="${a.id}">
            <div style="font-weight:800;font-size:13.5px;color:#fde68a;margin-bottom:6px;">⭐ Avalie seu atendimento · ${esc(a.service_name || 'Serviço')}</div>
            <div style="font-size:12.5px;margin-bottom:6px;">O serviço foi executado?
              <label style="margin-left:8px;"><input type="radio" name="v70Exec_${a.id}" value="1" checked> Sim</label>
              <label style="margin-left:10px;"><input type="radio" name="v70Exec_${a.id}" value="0"> Não</label>
            </div>
            <div style="display:flex;gap:6px;margin-bottom:7px;align-items:center;">
              <span style="font-size:12px;">Nota:</span>
              ${[1,2,3,4,5].map((st) => `<button type="button" class="icon-action-btn" data-v70-star="${st}" data-v70-appt="${a.id}" style="padding:4px 8px;${st <= 5 ? 'border-color:#facc15;color:#fde047;' : ''}">${st}★</button>`).join('')}
              <input type="hidden" id="v70RatingVal_${a.id}" value="5">
            </div>
            <textarea id="v70Comment_${a.id}" rows="2" placeholder="Deixe seu comentário sobre o atendimento..." style="width:100%;border-radius:8px;padding:7px;background:rgba(0,0,0,0.3);color:#fff;border:1px solid rgba(255,255,255,0.16);margin-bottom:7px;"></textarea>
            <button type="button" class="icon-action-btn" data-v70-submit-rate="${a.id}" style="background:#065f46;border-color:#10b981;color:#fff;font-weight:800;width:100%;">Enviar Avaliação</button>
          </div>`;
        }
      }
      host.innerHTML = html;
      host.querySelectorAll('[data-v70-resp-cancel]').forEach((btn) => {
        btn.onclick = async () => {
          const aid = Number(btn.dataset.v70RespCancel);
          const accept = btn.dataset.v70Accept === '1';
          const r = await api('/api/public/appointment/respond-cancel', { method: 'POST', body: JSON.stringify({ appointment_id: aid, accept, booking_key: bookingKey(aid) }) });
          if (r.ok) {
            toast(r.data.message || (accept ? 'Serviço cancelado!' : 'Marcação mantida!'));
            const item = (state.history || []).find((x) => Number(x.id) === aid);
            if (item) {
              if (accept) item.status = 'cancelado';
              else item.client_declined_cancel = 1;
            }
            renderV70ClientActions();
          } else toast(r.data?.error || 'Erro ao responder.');
        };
      });
      host.querySelectorAll('[data-v70-star]').forEach((b) => {
        b.onclick = () => {
          const aid = b.dataset.v70Appt;
          const val = Number(b.dataset.v70Star);
          const inp = document.getElementById(`v70RatingVal_${aid}`);
          if (inp) inp.value = String(val);
          host.querySelectorAll(`[data-v70-appt="${aid}"]`).forEach((sb) => {
            const on = Number(sb.dataset.v70Star) <= val;
            sb.style.borderColor = on ? '#facc15' : 'rgba(255,255,255,0.15)';
            sb.style.color = on ? '#fde047' : '#94a3b8';
          });
        };
      });
      host.querySelectorAll('[data-v70-submit-rate]').forEach((b) => {
        b.onclick = async () => {
          const aid = Number(b.dataset.v70SubmitRate);
          const execEl = host.querySelector(`input[name="v70Exec_${aid}"]:checked`);
          const executed = !execEl || execEl.value === '1';
          const rating = Number(document.getElementById(`v70RatingVal_${aid}`)?.value || 5);
          const comment = (document.getElementById(`v70Comment_${aid}`)?.value || '').trim();
          const r = await api('/api/public/appointment/rate', { method: 'POST', body: JSON.stringify({ appointment_id: aid, executed, rating, comment, booking_key: bookingKey(aid) }) });
          if (r.ok) {
            toast('✅ Comentário e avaliação enviados!');
            const item = (state.history || []).find((x) => Number(x.id) === aid);
            if (item) {
              item.client_confirmed_executed = executed ? 1 : 0;
              item.client_rating = rating;
              item.client_review_comment = comment;
            }
            renderV70ClientActions();
          } else toast(r.data?.error || 'Erro ao enviar avaliação.');
        };
      });
    }
    if (!isPreview) setInterval(renderV70ClientActions, 6000);

    initSeasonality();
    init();
  function initSeasonality() {
    const now = new Date();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const y = now.getFullYear();
    const isXmas = (m === 12 && d >= 15 && d <= 25);
    const isNy = (m === 1 && d >= 1 && d <= 10);
    if (!isXmas && !isNy) return;
    const banner = document.createElement('div');
    banner.style.cssText = 'text-align:center;font-size:12px;font-weight:700;padding:6px 10px;border-radius:10px;margin-bottom:10px;background:rgba(16,185,129,0.12);border:1px solid rgba(245,158,11,0.35);color:#fde68a;';
    banner.textContent = isXmas ? '🎅 Feliz Natal! Boas festas da nossa barbearia ❄️' : `🎆 Feliz ${y}! Desejamos um excelente ano novo!`;
    const shell = document.querySelector('.app-shell');
    if (shell) shell.insertBefore(banner, shell.firstChild);
  }
})();
