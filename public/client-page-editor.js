(function () {
  'use strict';

  const DEFAULT_AMENITIES = [
    { key: 'wifi', label: 'Wi-Fi', icon: 'wifi', enabled: true },
    { key: 'ac', label: 'Clima', icon: 'ac', enabled: true },
    { key: 'cafe', label: 'Café', icon: 'cafe', enabled: true },
    { key: 'tv', label: 'TV', icon: 'tv', enabled: true },
    { key: 'parking', label: 'Vagas', icon: 'parking', enabled: false },
    { key: 'drinks', label: 'Bebidas', icon: 'drinks', enabled: false },
    { key: 'frigobar', label: 'Frigobar', icon: 'frigobar', enabled: false },
    { key: 'games', label: 'Sinuca', icon: 'games', enabled: false },
    { key: 'access_wheel', label: 'Acessível', icon: 'access_wheel', enabled: false },
    { key: 'access_visual', label: 'Braille/Visual', icon: 'access_visual', enabled: false },
    { key: 'access_audio', label: 'Auditiva', icon: 'access_audio', enabled: false }
  ];

  const cpState = {
    settings: null,
    services: [],
    gallery: [],
    amenities: DEFAULT_AMENITIES.map((a) => ({ ...a })),
    editingPhotoUrl: '',
    loaded: false
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function req(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function formatCentsInput(cents) {
    return (Number(cents || 0) / 100).toFixed(2).replace('.', ',');
  }

  function parseReaisToCents(val) {
    const clean = String(val || '').replace(/[^\d,\.]/g, '').replace(',', '.');
    const num = Number(clean);
    return Number.isFinite(num) ? Math.round(num * 100) : 0;
  }

  function pushLivePreview() {
    const frame = $('cpLivePreviewFrame');
    if (!frame || !frame.contentWindow || !cpState.settings) return;
    frame.contentWindow.postMessage({
      type: 'UB_LIVE_PREVIEW',
      shop: {
        shop_name: cpState.settings.shop_name,
        logo_data_url: cpState.settings.logo_data_url || '',
        open_hour: $('cpOpenHour')?.value || cpState.settings.open_hour || '09:00',
        close_hour: $('cpCloseHour')?.value || cpState.settings.close_hour || '20:00',
        amenities: cpState.amenities,
        show_unavailable_amenities: $('cpShowUnavailable')?.checked !== false,
        client_show_prices: $('cpShowPrices')?.checked !== false,
        client_prepay_enabled: $('cpAllowPrepay')?.checked !== false
      },
      services: cpState.services
    }, window.location.origin);
  }

  const AMENITY_HINTS = {
    wifi: 'Rede Wi-Fi disponível para clientes',
    ac: 'Ambiente climatizado (Ar-condicionado)',
    cafe: 'Café disponível para clientes (alguns itens podem ser cobrados à parte — informe-se no local)',
    tv: 'TV disponível na sala de espera',
    parking: 'Estacionamento / Vagas disponíveis no local',
    drinks: 'Bebidas disponíveis (algumas podem ser cobradas à parte — informe-se no local)',
    frigobar: 'Frigobar disponível (alguns itens podem ser cobrados à parte — informe-se no local)',
    games: 'Sinuca / Área de lazer disponível',
    accessible: 'Acesso facilitado (rampa / acessibilidade para PCD)'
  };

  function renderAmenitiesEditor() {
    const grid = $('cpAmenitiesEditorGrid');
    if (!grid) return;
    grid.innerHTML = cpState.amenities.map((a, idx) => {
      const desc = AMENITY_HINTS[a.key] || `${a.label} — disponível para o cliente`;
      const statusTxt = a.enabled ? 'Disponível (verde)' : 'Indisponível (escuro)';
      return `
      <button type="button" class="cp-amenity-pill ${a.enabled ? 'is-on' : 'is-off'}" data-am-idx="${idx}" title="${esc(desc)} · ${statusTxt}">
        <span class="cp-am-dot"></span>
        <span>${esc(a.label)}</span>
        ${a.custom ? `<span class="cp-am-del" data-del-am="${idx}" title="Remover">×</span>` : ''}
      </button>`;
    }).join('');

    grid.querySelectorAll('[data-am-idx]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const delIdx = e.target.getAttribute('data-del-am');
        if (delIdx !== null) {
          e.stopPropagation();
          cpState.amenities.splice(Number(delIdx), 1);
        } else {
          const i = Number(btn.dataset.amIdx);
          cpState.amenities[i].enabled = !cpState.amenities[i].enabled;
        }
        renderAmenitiesEditor();
        pushLivePreview();
      });
    });
  }

  async function loadClientPageStudio() {
    const [setR, svcR, galR] = await Promise.all([
      req('/api/settings'),
      req('/api/services'),
      req('/api/gallery')
    ]);
    if (!setR.ok || !setR.data.settings) return;
    cpState.settings = setR.data.settings;
    cpState.services = svcR.ok ? (svcR.data.services || []) : [];
    cpState.gallery = galR.ok ? (galR.data.gallery || []) : [];

    let parsedAm = [];
    try { parsedAm = JSON.parse(cpState.settings.amenities_json || '[]'); } catch {}
    cpState.amenities = Array.isArray(parsedAm) && parsedAm.length ? parsedAm : DEFAULT_AMENITIES.map((a) => ({ ...a }));

    const slug = cpState.settings.public_slug || `barbearia-${cpState.settings.uid}`;
    const publicUrl = `${window.location.origin}/agendar/${encodeURIComponent(slug)}`;
    if ($('cpPublicUrlReadonly')) $('cpPublicUrlReadonly').value = publicUrl;
    if ($('btnOpenPublicBookingLink')) $('btnOpenPublicBookingLink').href = publicUrl;
    if ($('cpOpenHour')) $('cpOpenHour').value = cpState.settings.open_hour || '09:00';
    if ($('cpCloseHour')) $('cpCloseHour').value = cpState.settings.close_hour || '20:00';
    if ($('cpShowUnavailable')) $('cpShowUnavailable').checked = cpState.settings.show_unavailable_amenities !== 0;
    if ($('cpShowPrices')) $('cpShowPrices').checked = cpState.settings.client_show_prices !== 0;
    if ($('cpAllowPrepay')) $('cpAllowPrepay').checked = cpState.settings.client_prepay_enabled !== 0;
    if ($('cpPrepayRequired')) $('cpPrepayRequired').checked = cpState.settings.client_prepay_required === 1;
    if ($('cpCancelNoticeHours')) $('cpCancelNoticeHours').value = String(cpState.settings.cancel_notice_hours || 2);
    if ($('cpPrepayRuleMode')) {
      const m = ['nenhum', 'todos', 'selecionados'].includes(cpState.settings.prepay_rule_mode)
        ? cpState.settings.prepay_rule_mode
        : (cpState.settings.client_prepay_required === 1 ? 'todos' : 'nenhum');
      $('cpPrepayRuleMode').value = m;
    }
    const minAdv = Math.max(5, Number(cpState.settings.min_advance_min || 30));
    if ($('cpMinAdvancePreset')) {
      const presets = [5, 10, 20, 30, 40, 50, 60];
      if (presets.includes(minAdv)) {
        $('cpMinAdvancePreset').value = String(minAdv);
        $('cpMinAdvanceCustomWrap')?.classList.add('hidden');
      } else {
        $('cpMinAdvancePreset').value = 'custom';
        $('cpMinAdvanceCustomWrap')?.classList.remove('hidden');
        if ($('cpMinAdvanceCustomHours')) $('cpMinAdvanceCustomHours').value = String(Math.floor(minAdv / 60));
        if ($('cpMinAdvanceCustomMins')) $('cpMinAdvanceCustomMins').value = String(minAdv % 60);
      }
    }
    if ($('cpClientCanCancel')) $('cpClientCanCancel').checked = cpState.settings.client_can_cancel !== 0;
    const cUnit = ['minutes', 'hours', 'days'].includes(cpState.settings.cancel_deadline_unit) ? cpState.settings.cancel_deadline_unit : 'hours';
    const cVal = Number(cpState.settings.cancel_deadline_value || 2);
    if ($('cpCancelDeadlineUnit')) $('cpCancelDeadlineUnit').value = cUnit;
    if ($('cpCancelHoursVal') && cUnit === 'hours') $('cpCancelHoursVal').value = String(Math.max(1, Math.min(10, cVal)));
    if ($('cpCancelDaysVal') && cUnit === 'days') $('cpCancelDaysVal').value = String(Math.max(1, Math.min(3, cVal)));
    if ($('cpCancelShowToClient')) $('cpCancelShowToClient').checked = cpState.settings.cancel_show_to_client !== 0;
    if ($('cpCancelFeeEnabled')) $('cpCancelFeeEnabled').checked = cpState.settings.cancel_fee_enabled === 1;
    const fType = cpState.settings.cancel_fee_type === 'percent' ? 'percent' : 'fixed';
    if ($('cpCancelFeeType')) $('cpCancelFeeType').value = fType;
    if ($('cpCancelFeeValue')) {
      $('cpCancelFeeValue').value = fType === 'percent'
        ? String(Number(cpState.settings.cancel_fee_pct || 0))
        : formatCentsInput(cpState.settings.cancel_fee_cents || 0);
    }
    syncBookingPolicyUI();
    if ($('cpAllowBasicBooking')) $('cpAllowBasicBooking').checked = cpState.settings.allow_basic_booking !== 0;
    if ($('cpClientCanPickBarber')) $('cpClientCanPickBarber').checked = cpState.settings.client_can_pick_barber !== 0;
    if ($('cpCardProvider')) $('cpCardProvider').value = cpState.settings.card_gateway_provider || '';
    if ($('cpCardCheckoutUrl')) $('cpCardCheckoutUrl').value = cpState.settings.card_checkout_url || '';
    if ($('cpOwnerIsBarber')) $('cpOwnerIsBarber').checked = cpState.settings.owner_is_barber !== 0;
    if ($('shopAccessCodeBadge')) $('shopAccessCodeBadge').textContent = cpState.settings.shop_access_code || '---';
    if ($('identityShopCodeBadge')) $('identityShopCodeBadge').textContent = cpState.settings.shop_access_code || '---';
    const defaultWaEditable = 'Olá! 👋 Seja muito bem-vindo(a)! Para fazer seu agendamento em segundos (sem baixar nenhum aplicativo), basta clicar no link abaixo:';
    if ($('cpWaGreetingMsg')) {
      $('cpWaGreetingMsg').value = (cpState.settings.whatsapp_greeting_msg && cpState.settings.whatsapp_greeting_msg.trim())
        ? cpState.settings.whatsapp_greeting_msg
        : defaultWaEditable;
    }
    if ($('cpWaFixedLinkPreview')) {
      $('cpWaFixedLinkPreview').innerHTML = `🔒 <strong>Parte fixa protegida:</strong> *${esc(cpState.settings.shop_name)}* (negrito no WhatsApp) + <code>${esc(publicUrl)}</code>`;
    }

    renderAmenitiesEditor();

    const frame = $('cpLivePreviewFrame');
    if (frame) {
      const targetSrc = `/agendar?uid=${cpState.settings.uid}&preview=1`;
      if (!frame.src || !frame.src.includes(`uid=${cpState.settings.uid}`)) {
        frame.src = targetSrc;
        frame.onload = () => setTimeout(pushLivePreview, 180);
      } else {
        pushLivePreview();
      }
    }
    cpState.loaded = true;
    enhanceServicesListWithEditButtons();
  }

  function syncBookingPolicyUI() {
    const preset = $('cpMinAdvancePreset')?.value || '30';
    $('cpMinAdvanceCustomWrap')?.classList.toggle('hidden', preset !== 'custom');

    const canCancel = $('cpClientCanCancel')?.checked !== false;
    $('cpCancelRulesBox')?.classList.toggle('hidden', !canCancel);

    const unit = $('cpCancelDeadlineUnit')?.value || 'hours';
    $('cpCancelHoursWrap')?.classList.toggle('hidden', unit !== 'hours');
    $('cpCancelDaysWrap')?.classList.toggle('hidden', unit !== 'days');
    if ($('cpCancelHoursVal')) $('cpCancelHoursVal').disabled = (unit !== 'hours');
    if ($('cpCancelDaysVal')) $('cpCancelDaysVal').disabled = (unit !== 'days');

    const feeOn = Boolean($('cpCancelFeeEnabled')?.checked);
    $('cpCancelFeeBox')?.classList.toggle('hidden', !feeOn);
    const fType = $('cpCancelFeeType')?.value || 'fixed';
    const fixedBtn = $('btnCpFeeFixedToggle');
    if (fixedBtn) {
      const isFixed = fType === 'fixed';
      fixedBtn.style.background = isFixed ? '#065f46' : 'rgba(255,255,255,0.06)';
      fixedBtn.style.borderColor = isFixed ? '#10b981' : 'rgba(148,163,184,0.35)';
      fixedBtn.style.color = isFixed ? '#ffffff' : '#cbd5e1';
      fixedBtn.textContent = isFixed ? '✓ Valor Fixo (R$)' : 'Porcentagem (%) · Clique p/ Valor Fixo';
    }
    if ($('cpCancelFeeValLabel')) $('cpCancelFeeValLabel').textContent = fType === 'percent' ? 'Porcentagem sobre o serviço (%)' : 'Valor Fixo da Taxa (R$)';
    if ($('cpCancelFeeValue')) $('cpCancelFeeValue').placeholder = fType === 'percent' ? 'Ex: 20' : 'Ex: 15,00';
  }
  $('btnCpFeeFixedToggle')?.addEventListener('click', async () => {
    const sel = $('cpCancelFeeType');
    if (!sel) return;
    sel.value = sel.value === 'fixed' ? 'percent' : 'fixed';
    syncBookingPolicyUI();
  });

  function computeMinAdvanceFromUI() {
    const preset = $('cpMinAdvancePreset')?.value || '30';
    if (preset !== 'custom') return Math.max(5, Number(preset) || 30);
    const hrs = Math.max(0, Math.min(24, Number($('cpMinAdvanceCustomHours')?.value || 0)));
    const mins = Math.max(0, Math.min(59, Number($('cpMinAdvanceCustomMins')?.value || 0)));
    return Math.max(5, hrs * 60 + mins);
  }

  ['cpMinAdvancePreset', 'cpClientCanCancel', 'cpCancelDeadlineUnit', 'cpCancelFeeEnabled', 'cpCancelFeeType'].forEach((id) => {
    document.addEventListener('change', async (ev) => {
      if (ev.target && ev.target.id === id) syncBookingPolicyUI();
    });
  });

  async function saveClientPageSettings() {
    if (!cpState.settings) return;
    const status = $('cpSaveStatus');
    if (status) status.textContent = 'Salvando...';
    const minAdvMin = computeMinAdvanceFromUI();
    const prepayRuleMode = $('cpPrepayRuleMode')?.value || 'nenhum';
    const canCancel = $('cpClientCanCancel')?.checked !== false;
    const cancelUnit = $('cpCancelDeadlineUnit')?.value || 'hours';
    const cancelVal = cancelUnit === 'days'
      ? Number($('cpCancelDaysVal')?.value || 1)
      : (cancelUnit === 'minutes' ? 30 : Number($('cpCancelHoursVal')?.value || 2));
    const feeOn = Boolean($('cpCancelFeeEnabled')?.checked);
    const feeType = $('cpCancelFeeType')?.value === 'percent' ? 'percent' : 'fixed';
    const rawFeeVal = $('cpCancelFeeValue')?.value || '0';
    const feeCents = feeType === 'fixed' ? parseReaisToCents(rawFeeVal) : 0;
    const feePct = feeType === 'percent' ? Math.max(0, Math.min(100, Math.round(Number(String(rawFeeVal).replace(',', '.')) || 0))) : 0;
    const r = await req('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        open_hour: $('cpOpenHour')?.value || '09:00',
        close_hour: $('cpCloseHour')?.value || '20:00',
        amenities: cpState.amenities,
        show_unavailable_amenities: $('cpShowUnavailable')?.checked !== false,
        client_show_prices: $('cpShowPrices')?.checked !== false,
        client_prepay_enabled: $('cpAllowPrepay')?.checked !== false,
        client_prepay_required: prepayRuleMode !== 'nenhum',
        prepay_rule_mode: prepayRuleMode,
        min_advance_min: minAdvMin,
        client_can_cancel: canCancel,
        cancel_deadline_unit: cancelUnit,
        cancel_deadline_value: cancelVal,
        cancel_notice_hours: cancelUnit === 'days' ? cancelVal * 24 : (cancelUnit === 'minutes' ? 1 : cancelVal),
        cancel_fee_enabled: feeOn,
        cancel_show_to_client: $('cpCancelShowToClient')?.checked !== false,
        allow_basic_booking: $('cpAllowBasicBooking')?.checked !== false,
        cancel_fee_type: feeType,
        cancel_fee_cents: feeCents,
        cancel_fee_pct: feePct,
        client_can_pick_barber: $('cpClientCanPickBarber')?.checked !== false,
        card_gateway_provider: $('cpCardProvider')?.value || '',
        card_checkout_url: $('cpCardCheckoutUrl')?.value?.trim() || '',
        owner_is_barber: $('cpOwnerIsBarber')?.checked !== false,
        whatsapp_greeting_msg: $('cpWaGreetingMsg')?.value || ''
      })
    });
    if (r.ok) {
      cpState.settings = r.data.settings;
      if (status) status.textContent = '✓ Salvo e atualizado na página do cliente!';
      pushLivePreview();
      setTimeout(() => { if (status) status.textContent = ''; }, 3000);
    } else {
      if (status) status.textContent = r.data.error || 'Erro ao salvar.';
    }
  }

  // --- Service Photo + Details Edit Modal (for Owner/Barber only!) ---
  function openEditServiceModal(svc) {
    if (!svc) return;
    $('editSvcId').value = String(svc.id);
    $('editSvcName').value = svc.name || '';
    $('editSvcPrice').value = formatCentsInput(svc.price_cents);
    $('editSvcDuration').value = String(svc.duration_min || 30);
    cpState.editingPhotoUrl = svc.photo_url || '/gallery/corte-degrade.jpg';
    $('editSvcPhotoPreview').src = cpState.editingPhotoUrl;

    const gGrid = $('editSvcGalleryGrid');
    gGrid.innerHTML = cpState.gallery.map((g) => `
      <button type="button" class="svc-gal-item ${cpState.editingPhotoUrl === g.url ? 'selected' : ''}" data-gal-url="${esc(g.url)}">
        <img src="${esc(g.url)}" alt="${esc(g.label)}" loading="lazy" />
        <span>${esc(g.label)}</span>
      </button>
    `).join('');

    gGrid.querySelectorAll('[data-gal-url]').forEach((btn) => {
      btn.onclick = () => {
        cpState.editingPhotoUrl = btn.dataset.galUrl;
        $('editSvcPhotoPreview').src = cpState.editingPhotoUrl;
        gGrid.querySelectorAll('.svc-gal-item').forEach((x) => x.classList.remove('selected'));
        btn.classList.add('selected');
      };
    });

    $('modalEditService').classList.remove('hidden');
  }

  function closeEditServiceModal() {
    $('modalEditService')?.classList.add('hidden');
  }

  function enhanceServicesListWithEditButtons() {
    // Now rendered natively in app.js with 01/02/03 numbering, thumbnail & clean "✏ Editar" button
  }

  function compressImageFileToDataUrl(file, maxDim = 640, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Erro ao ler imagem.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Formato de imagem inválido.'));
        img.onload = () => {
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL('image/jpeg', quality);
          resolve(out);
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  // Global 5-step Undo Stack for Services (Add / Edit / Delete) with Floating Sticky Button
  const undoStack = [];
  const MAX_UNDO = 5;
  function updateFloatingUndoUI() {
    const btn = $('btnFloatingUndo');
    const cnt = $('floatingUndoCount');
    if (!btn) return;
    if (undoStack.length > 0) {
      btn.classList.remove('hidden');
      if (cnt) cnt.textContent = String(undoStack.length);
      btn.title = `Desfazer: ${undoStack[undoStack.length - 1].label} (${undoStack.length} ações no histórico)`;
    } else {
      btn.classList.add('hidden');
    }
  }
  window.ubPushUndoAction = function (action) {
    if (!action) return;
    undoStack.push(action);
    while (undoStack.length > MAX_UNDO) undoStack.shift();
    updateFloatingUndoUI();
  };

  async function executeUndoLastAction() {
    if (!undoStack.length) return;
    const act = undoStack.pop();
    updateFloatingUndoUI();
    try {
      if (act.type === 'add_service' && act.service?.id) {
        await req(`/api/services/${act.service.id}`, { method: 'DELETE' });
      } else if (act.type === 'delete_service' && act.service) {
        await req('/api/services', {
          method: 'POST',
          body: JSON.stringify({
            name: act.service.name,
            price_cents: act.service.price_cents,
            duration_min: act.service.duration_min || 30,
            photo_url: act.service.photo_url || ''
          })
        });
      } else if (act.type === 'edit_service' && act.before?.id) {
        await req(`/api/services/${act.before.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: act.before.name,
            price_cents: act.before.price_cents,
            duration_min: act.before.duration_min || 30,
            photo_url: act.before.photo_url || ''
          })
        });
      }
      await loadClientPageStudio();
      if (typeof window.loadDashboard === 'function') window.loadDashboard();
      else window.location.reload();
    } catch (err) {
      await window.ubDialog.alert('Não foi possível desfazer: ' + (err.message || 'erro'));
    }
  }

  window.ubOpenEditServiceById = async function (sid) {
    if (!cpState.gallery.length) {
      const galR = await req('/api/gallery');
      if (galR.ok) cpState.gallery = galR.data.gallery || [];
    }
    const svcR = await req('/api/services');
    if (svcR.ok) cpState.services = svcR.data.services || [];
    const matched = cpState.services.find((s) => Number(s.id) === Number(sid));
    if (matched) openEditServiceModal(matched);
  };

  function showHoursRequiredAlert7s(missingFields) {
    const existing = document.getElementById('ubHoursGuardOverlay');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'ubHoursGuardOverlay';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.52);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;';
    wrap.innerHTML = `
      <div style="position:relative;max-width:460px;width:100%;background:#1e1610;border:2px solid #f59e0b;border-radius:16px;padding:18px 20px;color:#fef3c7;box-shadow:0 20px 50px rgba(0,0,0,0.65);">
        <button type="button" id="ubHoursGuardClose" aria-label="Fechar" style="position:absolute;top:10px;right:12px;background:transparent;border:none;color:#fde68a;font-size:1.2rem;cursor:pointer;">✕</button>
        <div style="font-weight:800;font-size:1rem;color:#fbbf24;margin-bottom:8px;">⚠️ Configure os horários antes de compartilhar o link!</div>
        <div style="font-size:0.84rem;line-height:1.5;color:#fde68a;">
          Para os clientes conseguirem escolher horários corretamente, preencha antes:<br>
          <strong>${esc(missingFields.join(' · '))}</strong><br>
          <span style="color:#cbd5e1;font-size:0.78rem;">Você encontra esses campos na aba <strong>Configurações → Página do Cliente</strong> (Horário de Abertura e Fechamento) e <strong>Configurações → Identidade</strong>.</span>
        </div>
        <div style="font-size:0.72rem;color:#94a3b8;margin-top:10px;">Este aviso fecha automaticamente em 7 segundos, ou clique no ✕ / fora do quadro.</div>
      </div>`;
    const close = () => { if (wrap.parentNode) wrap.remove(); };
    wrap.addEventListener('click', async (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('#ubHoursGuardClose')?.addEventListener('click', close);
    document.body.appendChild(wrap);
    setTimeout(close, 7000);
  }

  function checkShareHoursReady() {
    const openH = ($('cpOpenHour')?.value || cpState.settings?.open_hour || '').trim();
    const closeH = ($('cpCloseHour')?.value || cpState.settings?.close_hour || '').trim();
    const shopName = (cpState.settings?.shop_name || '').trim();
    const missing = [];
    if (!openH || !/^\d{2}:\d{2}$/.test(openH)) missing.push('Horário de Abertura (Configurações → Página do Cliente)');
    if (!closeH || !/^\d{2}:\d{2}$/.test(closeH)) missing.push('Horário de Fechamento (Configurações → Página do Cliente)');
    if (!shopName) missing.push('Nome da Barbearia (Configurações → Identidade)');
    if (missing.length) {
      showHoursRequiredAlert7s(missing);
      return false;
    }
    return true;
  }

  function wireEvents() {
    $('btnCopyPublicBookingLink')?.addEventListener('click', async () => {
      if (!checkShareHoursReady()) return;
      const val = $('cpPublicUrlReadonly')?.value;
      if (!val) return;
      navigator.clipboard?.writeText(val).then(() => {
        const st = $('cpSaveStatus');
        if (st) { st.textContent = '✓ Link copiado! Cole no WhatsApp ou bio do Instagram.'; setTimeout(() => { st.textContent = ''; }, 3000); }
      });
    });

    $('btnAddCustomAmenity')?.addEventListener('click', async () => {
      const inp = $('cpCustomAmenityInput');
      const label = (inp?.value || '').trim();
      if (!label) return;
      cpState.amenities.push({ key: `custom_${Date.now()}`, label: label.slice(0, 24), icon: 'star', enabled: true, custom: true });
      inp.value = '';
      renderAmenitiesEditor();
      pushLivePreview();
    });

    ['cpOpenHour', 'cpCloseHour', 'cpShowUnavailable', 'cpShowPrices', 'cpAllowPrepay'].forEach((id) => {
      $(id)?.addEventListener('change', pushLivePreview);
    });

    $('btnSaveClientPageSettings')?.addEventListener('click', saveClientPageSettings);
    $('btnCloseEditService')?.addEventListener('click', closeEditServiceModal);
    $('btnCancelEditService')?.addEventListener('click', closeEditServiceModal);

    $('editSvcPhotoUpload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        cpState.editingPhotoUrl = await compressImageFileToDataUrl(file, 640, 0.82);
        $('editSvcPhotoPreview').src = cpState.editingPhotoUrl;
      } catch (err) {
        await window.ubDialog.alert(err.message || 'Erro ao carregar foto.');
      }
    });

    // Add-Service Photo Picker (Gallery + File Upload right in the Add Service form!)
    $('btnPickNewSvcGallery')?.addEventListener('click', async () => {
      const wrap = $('newSvcGalleryWrap');
      const grid = $('newSvcGalleryGrid');
      if (!wrap || !grid) return;
      if (!cpState.gallery.length) {
        const galR = await req('/api/gallery');
        if (galR.ok) cpState.gallery = galR.data.gallery || [];
      }
      const curUrl = ($('newSvcPhotoUrl')?.value || '').trim();
      grid.innerHTML = cpState.gallery.map((g) => `
        <button type="button" class="svc-gal-item ${curUrl === g.url ? 'selected' : ''}" data-new-gal-url="${esc(g.url)}" data-new-gal-label="${esc(g.label)}">
          <img src="${esc(g.url)}" alt="${esc(g.label)}" loading="lazy" />
          <span>${esc(g.label)}</span>
        </button>
      `).join('');
      grid.querySelectorAll('[data-new-gal-url]').forEach((btn) => {
        btn.onclick = () => {
          const url = btn.dataset.newGalUrl;
          if ($('newSvcPhotoUrl')) $('newSvcPhotoUrl').value = url;
          if ($('newSvcPhotoPreview')) $('newSvcPhotoPreview').src = url;
          if ($('newSvcPhotoLabel')) $('newSvcPhotoLabel').textContent = btn.dataset.newGalLabel || 'Foto selecionada';
          wrap.classList.add('hidden');
        };
      });
      wrap.classList.toggle('hidden');
    });

    $('newSvcPhotoUpload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await compressImageFileToDataUrl(file, 640, 0.82);
        if ($('newSvcPhotoUrl')) $('newSvcPhotoUrl').value = dataUrl;
        if ($('newSvcPhotoPreview')) { $('newSvcPhotoPreview').src = dataUrl; $('newSvcPhotoPreview').style.opacity = '1'; }
        if ($('newSvcPhotoLabel')) $('newSvcPhotoLabel').textContent = `Foto: ${file.name.slice(0, 26)}`;
        $('newSvcGalleryWrap')?.classList.add('hidden');
      } catch (err) {
        await window.ubDialog.alert(err.message || 'Erro ao carregar foto.');
      }
    });

    const emptyPhotoSvg = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0f172a"/><text x="32" y="38" text-anchor="middle" fill="#64748b" font-size="11" font-family="sans-serif">Sem foto</text></svg>');
    $('btnRemoveNewSvcPhoto')?.addEventListener('click', async (e) => {
      e.preventDefault();
      if ($('newSvcPhotoUrl')) $('newSvcPhotoUrl').value = 'none';
      if ($('newSvcPhotoPreview')) $('newSvcPhotoPreview').src = emptyPhotoSvg;
      if ($('newSvcPhotoLabel')) $('newSvcPhotoLabel').textContent = 'Sem imagem (removida)';
    });
    $('btnRemoveEditSvcPhoto')?.addEventListener('click', async (e) => {
      e.preventDefault();
      cpState.editingPhotoUrl = 'none';
      if ($('editSvcPhotoPreview')) $('editSvcPhotoPreview').src = emptyPhotoSvg;
    });

    $('btnFloatingUndo')?.addEventListener('click', executeUndoLastAction);
    $('btnConfigImportClients')?.addEventListener('click', async () => {
      $('btnOpenImportClients')?.click();
    });

    $('editServiceForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = Number($('editSvcId').value);
      const prevSvc = cpState.services.find((s) => Number(s.id) === id);
      const r = await req(`/api/services/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: $('editSvcName').value.trim(),
          price_cents: parseReaisToCents($('editSvcPrice').value),
          duration_min: Number($('editSvcDuration').value) || 30,
          photo_url: cpState.editingPhotoUrl
        })
      });
      if (r.ok) {
        if (prevSvc && typeof window.ubPushUndoAction === 'function') {
          window.ubPushUndoAction({ type: 'edit_service', before: { ...prevSvc }, label: `Editar "${prevSvc.name}"` });
        }
        closeEditServiceModal();
        await loadClientPageStudio();
        if (typeof window.loadDashboard === 'function') window.loadDashboard();
        else window.location.reload();
      } else {
        await window.ubDialog.alert(r.data.error || 'Erro ao atualizar serviço.');
      }
    });

    // Observe tab switches & services list re-renders so edit buttons stay attached
    document.querySelectorAll('[data-tab="config"], [data-tab="equipe"], [data-tab="caixa"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        setTimeout(() => {
          loadClientPageStudio();
          loadProductCommissions();
          loadPartnerProfitDistribution();
          enhancePartnersListWithResetButtons();
        }, 140);
      });
    });
    const svcListEl = $('servicesList');
    if (svcListEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => enhanceServicesListWithEditButtons()).observe(svcListEl, { childList: true });
    }
    const partnersListEl = $('partnersList');
    if (partnersListEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => enhancePartnersListWithResetButtons()).observe(partnersListEl, { childList: true });
    }

    // Protected WhatsApp Business Greeting: Edit / Restore / Copy (keeps *ShopName* + Official Link locked!)
    $('btnToggleEditWaGreeting')?.addEventListener('click', async () => {
      const ta = $('cpWaGreetingMsg');
      const btn = $('btnToggleEditWaGreeting');
      if (!ta) return;
      if (ta.readOnly) {
        ta.readOnly = false;
        ta.style.borderColor = '#10b981';
        ta.focus();
        btn.textContent = '💾 Salvar edição';
      } else {
        ta.readOnly = true;
        ta.style.borderColor = 'rgba(255,255,255,0.12)';
        btn.textContent = '✏ Editar texto';
        saveClientPageSettings();
      }
    });
    $('btnRestoreWaGreeting')?.addEventListener('click', async () => {
      const ta = $('cpWaGreetingMsg');
      if (!ta) return;
      ta.value = 'Olá! 👋 Seja muito bem-vindo(a)! Para fazer seu agendamento em segundos (sem baixar nenhum aplicativo), basta clicar no link abaixo:';
      ta.readOnly = true;
      if ($('btnToggleEditWaGreeting')) $('btnToggleEditWaGreeting').textContent = '✏ Editar texto';
      saveClientPageSettings();
    });
    $('btnCopyWaGreeting')?.addEventListener('click', async () => {
      if (!checkShareHoursReady()) return;
      const customText = ($('cpWaGreetingMsg')?.value || '').trim();
      const shopName = cpState.settings?.shop_name || 'Barbearia';
      const pubUrl = $('cpPublicUrlReadonly')?.value || `${window.location.origin}/agendar`;
      const fullMsg = `*${shopName}*\n${customText}\n${pubUrl}`;
      navigator.clipboard?.writeText(fullMsg).then(() => {
        const st = $('cpSaveStatus');
        if (st) { st.textContent = '✓ Mensagem completa (com nome em negrito + link protegido) copiada!'; setTimeout(() => { st.textContent = ''; }, 3500); }
      });
    });

    // Copy Unique Shop Access Code for Partners
    $('btnCopyShopAccessCode')?.addEventListener('click', async () => {
      const code = $('shopAccessCodeBadge')?.textContent?.trim();
      if (!code || code === '---') return;
      navigator.clipboard?.writeText(code).then(() => {
        const b = $('btnCopyShopAccessCode');
        b.textContent = '✓ Copiado!';
        setTimeout(() => { b.textContent = '📋 Copiar Código'; }, 2200);
      });
    });

    // Partner Multi-Shop Login Form & Forgot Password -> Main Owner Alert
    $('btnOpenPartnerLogin')?.addEventListener('click', async () => {
      $('loginForm')?.classList.add('hidden');
      $('partnerLoginForm')?.classList.remove('hidden');
    });
    $('btnBackOwnerLogin')?.addEventListener('click', async () => {
      $('partnerLoginForm')?.classList.add('hidden');
      $('loginForm')?.classList.remove('hidden');
    });
    $('partnerLoginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = $('partnerLoginMsg');
      msg.textContent = 'Verificando código da barbearia e credenciais...';
      const r = await req('/api/auth/partner-login', {
        method: 'POST',
        body: JSON.stringify({
          shop_code: $('pLoginShopCode').value.trim().toUpperCase(),
          email: $('pLoginEmail').value.trim(),
          password: $('pLoginPassword').value
        })
      });
      if (r.ok) {
        msg.style.color = '#6ee7b7';
        msg.textContent = '✓ Acesso autorizado! Abrindo barbearia...';
        window.location.reload();
      } else {
        msg.style.color = '#fca5a5';
        msg.textContent = r.data.error || 'Falha no login de sócio.';
      }
    });
    $('btnPartnerForgotPwd')?.addEventListener('click', async () => {
      const shopCode = $('pLoginShopCode')?.value.trim().toUpperCase();
      const email = $('pLoginEmail')?.value.trim();
      const msg = $('partnerLoginMsg');
      if (!shopCode || !email) {
        msg.style.color = '#fde68a';
        msg.textContent = 'Informe primeiro o Código da Barbearia e seu E-mail acima para avisar o Dono Principal.';
        return;
      }
      const r = await req('/api/auth/partner-recover/request', { method: 'POST', body: JSON.stringify({ shop_code: shopCode, email }) });
      msg.style.color = r.ok ? '#6ee7b7' : '#fca5a5';
      msg.textContent = r.data.message || r.data.error || 'Erro ao solicitar nova senha.';
    });

    // Product Commissions Buttons
    $('btnProdCommSelectAll')?.addEventListener('click', async () => {
      cpState.prodCommItems.forEach((it) => { it.commission_enabled = 1; });
      renderProductCommissions();
    });
    $('btnProdCommClearAll')?.addEventListener('click', async () => {
      cpState.prodCommItems.forEach((it) => { it.commission_enabled = 0; it.commission_pct = 0; });
      renderProductCommissions();
    });
    $('btnSaveProductCommissions')?.addEventListener('click', saveProductCommissions);

    // Partner Profit Distribution Controls
    const monthInp = $('profitDistMonth');
    if (monthInp && !monthInp.value) monthInp.value = new Date().toISOString().slice(0, 7);
    ['profitDistMonth', 'profitDistBasis', 'profitDistDeductComm'].forEach((id) => {
      $(id)?.addEventListener('change', loadPartnerProfitDistribution);
    });

    // Intercept owner_is_barber checkbox during signup & share_pct during partner creation
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/auth/register') && init && typeof init.body === 'string') {
          const parsed = JSON.parse(init.body);
          const cb = $('regOwnerIsBarber');
          if (cb && parsed.owner_is_barber === undefined) {
            parsed.owner_is_barber = cb.checked;
            init = { ...init, body: JSON.stringify(parsed) };
          }
        }
        if (url.endsWith('/api/partners') && init && init.method === 'POST' && typeof init.body === 'string') {
          const parsed = JSON.parse(init.body);
          const sp = $('partnerSharePct');
          if (sp && parsed.share_pct === undefined) {
            parsed.share_pct = Number(sp.value) || 0;
            init = { ...init, body: JSON.stringify(parsed) };
          }
        }
      } catch {}
      return origFetch.call(this, input, init);
    };
  }

  // --- Product Commissions (Enumerated, Checkbox-based, Repeat %, Strict Validation) ---
  cpState.prodCommItems = [];
  async function loadProductCommissions() {
    const listEl = $('productCommissionsList');
    if (!listEl) return;
    const r = await req('/api/inventory/commissions');
    if (!r.ok) return;
    cpState.prodCommItems = r.data.items || [];
    renderProductCommissions();
  }

  function renderProductCommissions() {
    const listEl = $('productCommissionsList');
    if (!listEl) return;
    if (!cpState.prodCommItems.length) {
      listEl.innerHTML = '<div class="muted" style="padding:10px;font-size:0.83rem;">Nenhum produto cadastrado no Estoque ainda. Cadastre produtos na aba Estoque para configurar comissões opcionais.</div>';
      return;
    }
    listEl.innerHTML = cpState.prodCommItems.map((it, idx) => `
      <div class="list-item" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;">
        <label style="display:flex;align-items:center;gap:8px;flex:1;cursor:pointer;">
          <input type="checkbox" class="pc-chk" data-pc-idx="${idx}" ${it.commission_enabled ? 'checked' : ''} style="width:16px;height:16px;accent-color:#10b981;">
          <span><strong>#${idx + 1}</strong> ${esc(it.name)} <small class="muted">${it.commission_enabled ? '' : '• Sem comissão'}</small></span>
        </label>
        <div style="display:flex;align-items:center;gap:6px;">
          <input type="number" class="pc-pct" data-pc-idx="${idx}" min="1" max="100" placeholder="%" value="${it.commission_enabled && it.commission_pct > 0 ? it.commission_pct : ''}" ${it.commission_enabled ? '' : 'disabled'} style="width:74px;padding:5px 7px;text-align:center;">
          <span class="muted" style="font-size:0.82rem;">%</span>
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('.pc-chk').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const i = Number(chk.dataset.pcIdx);
        cpState.prodCommItems[i].commission_enabled = chk.checked ? 1 : 0;
        if (!chk.checked) cpState.prodCommItems[i].commission_pct = 0;
        renderProductCommissions();
      });
    });
    listEl.querySelectorAll('.pc-pct').forEach((inp) => {
      inp.addEventListener('input', async () => {
        const i = Number(inp.dataset.pcIdx);
        const val = Number(inp.value) || 0;
        cpState.prodCommItems[i].commission_pct = val;
        if ($('chkRepeatProdCommPct')?.checked && val > 0) {
          cpState.prodCommItems.forEach((item, j) => {
            if (item.commission_enabled) {
              item.commission_pct = val;
              const other = listEl.querySelector(`.pc-pct[data-pc-idx="${j}"]`);
              if (other && other !== inp) other.value = String(val);
            }
          });
        }
      });
    });
  }

  async function saveProductCommissions() {
    const st = $('prodCommStatus');
    if (st) { st.style.color = '#93a1b8'; st.textContent = 'Validando e salvando...'; }
    const r = await req('/api/inventory/commissions', {
      method: 'PUT',
      body: JSON.stringify({ items: cpState.prodCommItems })
    });
    if (r.ok) {
      if (st) { st.style.color = '#6ee7b7'; st.textContent = '✓ Comissões de produtos salvas com sucesso!'; }
    } else {
      if (st) { st.style.color = '#fca5a5'; st.textContent = r.data.error || 'Erro ao salvar comissões.'; }
    }
  }

  // --- Partner Profit Distribution Table in Caixa (Bruto vs Líquido) ---
  function brl(c) { return (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }
  async function loadPartnerProfitDistribution() {
    const wrap = $('profitDistTableWrap');
    if (!wrap) return;
    const month = $('profitDistMonth')?.value || new Date().toISOString().slice(0, 7);
    const basis = $('profitDistBasis')?.value || 'liquido';
    const deduct = $('profitDistDeductComm')?.checked !== false ? '1' : '0';
    const r = await req(`/api/finance/partner-distribution?month=${encodeURIComponent(month)}&basis=${encodeURIComponent(basis)}&deduct_commissions=${deduct}`);
    if (!r.ok) return;
    const t = r.data.totals;
    $('profitDistSummary').innerHTML = `
      <span class="badge" style="padding:6px 10px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.35);border-radius:8px;font-size:0.8rem;">Faturamento Bruto: <strong>${brl(t.gross_cents)}</strong></span>
      <span class="badge" style="padding:6px 10px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);border-radius:8px;font-size:0.8rem;">Despesas/Saídas: <strong>- ${brl(t.expenses_cents)}</strong></span>
      <span class="badge" style="padding:6px 10px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);border-radius:8px;font-size:0.8rem;">Comissões Barbeiros: <strong>${deduct === '1' ? '- ' : '(não abatido) '}${brl(t.commissions_cents)}</strong></span>
      <span class="badge" style="padding:6px 10px;background:rgba(59,130,246,0.15);border:1px solid rgba(59,130,246,0.4);border-radius:8px;font-size:0.8rem;">Base Selecionada (${basis === 'bruto' ? 'Bruto' : 'Líquido'}): <strong>${brl(t.active_base_cents)}</strong></span>
    `;
    wrap.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:0.84rem;">
        <thead>
          <tr style="border-bottom:1px solid rgba(255,255,255,0.12);text-align:left;">
            <th style="padding:8px;">Sócio / Dono</th>
            <th style="padding:8px;">Participação</th>
            <th style="padding:8px;">Antes das Despesas (Bruto)</th>
            <th style="padding:8px;">Depois das Despesas (Líquido)</th>
            <th style="padding:8px;color:#6ee7b7;">Valor na Base Escolhida</th>
          </tr>
        </thead>
        <tbody>
          ${(r.data.partners || []).map((p) => `
            <tr style="border-bottom:1px solid rgba(255,255,255,0.06);">
              <td style="padding:8px;font-weight:700;">${esc(p.name)}</td>
              <td style="padding:8px;">${p.share_pct}%</td>
              <td style="padding:8px;">${brl(p.before_expenses_cents)}</td>
              <td style="padding:8px;">${brl(p.after_expenses_cents)}</td>
              <td style="padding:8px;font-weight:800;color:#6ee7b7;">${brl(p.selected_payout_cents)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  // --- Inject "🔑 Gerar Nova Senha" button into Partners List ---
  async function enhancePartnersListWithResetButtons() {
    const listEl = $('partnersList');
    if (!listEl) return;
    const r = await req('/api/partners');
    if (!r.ok) return;
    if (r.data.shop_access_code && $('shopAccessCodeBadge')) {
      $('shopAccessCodeBadge').textContent = r.data.shop_access_code;
    }
    const partners = r.data.partners || [];
    listEl.querySelectorAll('.list-item, .item').forEach((row) => {
      if (row.dataset.ubPwdEnhanced === '1') return;
      const txt = row.textContent || '';
      const matched = partners.find((p) => txt.includes(p.email) || txt.includes(p.name));
      if (!matched) return;
      row.dataset.ubPwdEnhanced = '1';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm';
      btn.style.marginLeft = '6px';
      btn.textContent = matched.pwd_reset_requested_at ? '🔑 Gerar Nova Senha (Solicitado!)' : '🔑 Nova Senha';
      btn.onclick = async () => {
        if (!(await window.ubDialog.confirm(`Gerar nova senha exclusiva para ${matched.name}? A senha antiga será cancelada imediatamente.`))) return;
        const rr = await req(`/api/partners/${matched.id}/reset-password`, { method: 'POST', body: '{}' });
        if (rr.ok) {
          const openWa = rr.data.whatsapp_url && await window.ubDialog.confirm(`Nova senha gerada para ${matched.name}:\n\nCódigo da Barbearia: ${rr.data.shop_access_code}\nNova Senha: ${rr.data.new_password}\n\nDeseja abrir o WhatsApp para enviar agora?`);
          if (openWa) window.open(rr.data.whatsapp_url, '_blank', 'noopener');
        } else {
          await window.ubDialog.alert(rr.data.error || 'Erro ao gerar nova senha.');
        }
      };
      row.appendChild(btn);
    });
  }

  // --- Filiais (Branches), Persistent Active Branch Banner & Real-Time Area Alerts ---
  cpState.units = [];
  cpState.branchesUnlocked = true;
  cpState.activeBranch = null;

  const AREA_LABELS = {
    '/api/services': 'Barbeiros & Serviços',
    '/api/barbers': 'Barbeiros & Serviços',
    '/api/appointments': 'Agenda',
    '/api/clients': 'Clientes & Fidelidade',
    '/api/cash': 'Caixa & Comissões',
    '/api/sales': 'Serviços & Caixa',
    '/api/inventory': 'Estoque',
    '/api/settings': 'Planos & Configurações'
  };

  async function loadBranches() {
    const r = await req('/api/units');
    if (!r.ok) return;
    cpState.units = r.data.units || [];
    cpState.branchesUnlocked = Boolean(r.data.branches_unlocked);
    const topBtn = $('btnOpenBranches');
    if (topBtn) {
      topBtn.textContent = cpState.branchesUnlocked
        ? `🏢 Filiais${cpState.units.length ? ` (${cpState.units.length})` : ''}`
        : '🔒 Filiais';
    }
    renderBranchesModalList();
    if (cpState.activeBranch) {
      const fresh = cpState.units.find((u) => u.id === cpState.activeBranch.id);
      if (fresh) {
        cpState.activeBranch = fresh;
        if ($('abbAlertCount')) $('abbAlertCount').textContent = String(fresh.unread_alerts || 0);
      }
    }
  }

  function renderBranchesModalList() {
    const lockEl = $('branchesLockNotice');
    const areaEl = $('branchesUnlockedArea');
    const listEl = $('branchesListWrap');
    if (!listEl) return;
    if (!cpState.branchesUnlocked) {
      lockEl?.classList.remove('hidden');
      areaEl?.classList.add('hidden');
      return;
    }
    lockEl?.classList.add('hidden');
    areaEl?.classList.remove('hidden');

    const sedeHtml = `
      <div class="list-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px;border:${!cpState.activeBranch ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.08)'};">
        <div>
          <strong>🏛 Sede Principal (${esc(cpState.settings?.shop_name || 'Matriz')})</strong>
          <div class="muted" style="font-size:0.78rem;">Controle geral da matriz e todas as filiais</div>
        </div>
        <button type="button" class="btn btn-sm ${!cpState.activeBranch ? 'btn-primary' : ''}" id="btnSelectSedePrincipal">${!cpState.activeBranch ? '✓ Ativa' : 'Abrir Sede'}</button>
      </div>
    `;
    const unitsHtml = cpState.units.map((u) => `
      <div class="list-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px;border:${cpState.activeBranch?.id === u.id ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.08)'};">
        <div>
          <strong>🏢 ${esc(u.name)}</strong> <span class="muted" style="font-size:0.76rem;">(${esc(u.unit_code)})</span>
          <div class="muted" style="font-size:0.76rem;">${esc(u.address || 'Sem endereço')} • Cota fixa: ${u.barber_quota} barbeiros • Repasse: ${u.split_mode === 'separate' ? `${u.split_services_pct}% Serv / ${u.split_products_pct}% Prod` : `${u.split_pct}% fixo`}</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm btn-primary" data-enter-branch="${u.id}">Abrir Filial</button>
        </div>
      </div>
    `).join('');

    listEl.innerHTML = sedeHtml + (unitsHtml || '<div class="muted" style="padding:10px;font-size:0.82rem;">Nenhuma filial cadastrada ainda. Crie sua primeira filial abaixo.</div>');

    $('btnSelectSedePrincipal')?.addEventListener('click', async () => {
      exitBranchMode();
      $('modalBranches')?.classList.add('hidden');
    });
    listEl.querySelectorAll('[data-enter-branch]').forEach((b) => {
      b.addEventListener('click', async () => {
        const u = cpState.units.find((x) => x.id === Number(b.dataset.enterBranch));
        if (u) enterBranchMode(u);
        $('modalBranches')?.classList.add('hidden');
      });
    });
  }

  function enterBranchMode(unit) {
    cpState.activeBranch = unit;
    const banner = $('activeBranchBanner');
    if (banner) {
      banner.classList.remove('hidden');
      $('abbBranchName').textContent = `${unit.name} (${unit.unit_code})`;
      $('abbAlertCount').textContent = String(unit.unread_alerts || 0);
    }
  }

  function exitBranchMode() {
    cpState.activeBranch = null;
    $('activeBranchBanner')?.classList.add('hidden');
  }

  function wireBranchEvents() {
    $('btnOpenBranches')?.addEventListener('click', async () => {
      await loadBranches();
      $('modalBranches')?.classList.remove('hidden');
    });
    $('btnCloseBranchesModal')?.addEventListener('click', () => $('modalBranches')?.classList.add('hidden'));
    $('btnExitBranchMode')?.addEventListener('click', exitBranchMode);

    $('btnBranchAlertsView')?.addEventListener('click', async () => {
      if (!cpState.activeBranch) return;
      const r = await req(`/api/units/${cpState.activeBranch.id}/alerts`);
      if (!r.ok) return;
      const list = r.data.alerts || [];
      if (!list.length) {
        await window.ubDialog.alert(`Nenhum aviso recente na filial ${cpState.activeBranch.name}.`);
      } else {
        const summary = list.slice(0, 8).map((a) => `• [${a.created_at.slice(0, 16).replace('T', ' ')}] ${a.actor_role} (${a.actor_name}) realizou alteração na área: ${a.area_label}`).join('\n');
        await window.ubDialog.alert(`🔔 Avisos de Alteração — ${cpState.activeBranch.name}:\n\n${summary}`);
        await req(`/api/units/${cpState.activeBranch.id}/alerts/read`, { method: 'POST', body: '{}' });
        loadBranches();
      }
    });

    $('newBranchForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await req('/api/units', {
        method: 'POST',
        body: JSON.stringify({
          name: $('newBranchName').value.trim(),
          barber_quota: Number($('newBranchQuota').value) || 3,
          address: $('newBranchAddress').value.trim(),
          phone: $('newBranchPhone').value.trim(),
          split_mode: $('newBranchSplitMode').value,
          split_pct: Number($('newBranchSplitPct').value) || 30,
          split_services_pct: Number($('newBranchSplitPct').value) || 30,
          split_products_pct: Number($('newBranchSplitProdPct').value) || 10
        })
      });
      if (r.ok) {
        $('newBranchForm').reset();
        await loadBranches();
        enterBranchMode(r.data.unit);
        $('modalBranches')?.classList.add('hidden');
      } else {
        await window.ubDialog.alert(r.data.error || 'Erro ao criar filial.');
      }
    });

    // Confirmation + Automatic Real-Time Area Alert whenever Manager modifies anything while inside a Filial
    const prevFetch = window.fetch;
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = (init && init.method ? init.method : 'GET').toUpperCase();
      if (cpState.activeBranch && ['POST', 'PUT', 'DELETE'].includes(method) && !url.includes('/api/units/')) {
        const matchedPrefix = Object.keys(AREA_LABELS).find((p) => url.includes(p));
        if (matchedPrefix) {
          const areaLabel = AREA_LABELS[matchedPrefix];
          const ok = await window.ubDialog.confirm(`🏢 Filial ativa: ${cpState.activeBranch.name}\n\nConfirmar alteração na área "${areaLabel}" desta filial?\n(A filial será avisada automaticamente em tempo real.)`);
          if (!ok) return new Response(JSON.stringify({ error: 'Alteração cancelada pelo gerente.' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
          const resp = await prevFetch.call(this, input, init);
          if (resp.ok) {
            prevFetch.call(this, `/api/units/${cpState.activeBranch.id}/notify-change`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ area_label: areaLabel })
            }).then(() => loadBranches()).catch(() => {});
          }
          return resp;
        }
      }
      return prevFetch.call(this, input, init);
    };
  }

  document.addEventListener('DOMContentLoaded', async () => {
    wireEvents();
    wireBranchEvents();
    const runAuthenticatedLoaders = () => {
      const appEl = document.getElementById('appView');
      if (!appEl || appEl.classList.contains('hidden')) return;
      loadClientPageStudio();
      loadProductCommissions();
      loadPartnerProfitDistribution();
      enhancePartnersListWithResetButtons();
      loadBranches();
    };
    setTimeout(runAuthenticatedLoaders, 700);
    window.addEventListener('ub:authenticated', () => setTimeout(runAuthenticatedLoaders, 200));
  });
})();
