(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function brl(c) {
    return (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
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

  // Auto-capture official referral link (?ref=CODE&download=1) and open Download/Create Account flow silently
  (function handleIncomingReferralLink() {
    try {
      const qs = new URLSearchParams(window.location.search);
      const ref = (qs.get('ref') || '').trim().toUpperCase();
      if (!ref) return;
      localStorage.setItem('ub_referred_by_code', ref);
      const isDownload = qs.get('download') === '1';
      window.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => {
          const authView = $('authView');
          if (authView && !authView.classList.contains('hidden')) {
            $('loginForm')?.classList.add('hidden');
            $('recoverForm')?.classList.add('hidden');
            $('registerForm')?.classList.remove('hidden');
            if (!$('ubRefBanner')) {
              const b = document.createElement('div');
              b.id = 'ubRefBanner';
              b.style.cssText = 'background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.45);border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:0.8rem;color:#d1fae5;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;';
              b.innerHTML = `<span>🎁 <strong>Convite oficial ativo (${esc(ref)})</strong> — Crie sua conta ou baixe o app para ganhar 15 dias grátis completos.</span><a href="https://play.google.com/store/apps/details?id=br.com.nexus.ultrabarber.twa" target="_blank" rel="noopener" class="btn btn-sm btn-primary" style="text-decoration:none;">⬇ Baixar App</a>`;
              const regForm = $('registerForm');
              if (regForm) regForm.insertBefore(b, regForm.firstChild);
            }
          } else if (isDownload) {
            const btnInst = document.getElementById('btnInstallApp') || document.querySelector('[href*="play.google.com"]');
            if (btnInst) btnInst.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 250);
      });
    } catch {}
  })();

  // 1. "👁 Ver como Cliente" Modal (Frosted Backdrop + Live Scrollable Smartphone Preview of Logged-in Shop!)
  async function openViewAsClientModal() {
    let bd = $('modalViewAsClient');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalViewAsClient';
      bd.className = 'ub-frosted-backdrop';
      bd.innerHTML = `
        <div class="ub-client-phone-stage">
          <div style="display:flex;justify-content:space-between;align-items:center;width:100%;max-width:360px;margin-bottom:10px;">
            <span style="font-size:0.86rem;font-weight:800;color:#6ee7b7;">👁 Visão Real do Cliente (Role para testar)</span>
            <button type="button" id="btnCloseViewAsClient" class="btn btn-sm" style="background:rgba(15,23,42,0.9);">✕ Fechar</button>
          </div>
          <div class="ub-client-phone-shell">
            <div class="phone-preview-notch"></div>
            <iframe id="viewAsClientIframe" title="Visão do Cliente" src="about:blank"></iframe>
          </div>
        </div>
      `;
      document.body.appendChild(bd);
      bd.addEventListener('click', (e) => { if (e.target === bd) bd.classList.remove('open'); });
      $('btnCloseViewAsClient').onclick = () => bd.classList.remove('open');
    }
    const meR = await api('/api/auth/me');
    const uid = (meR.ok && meR.data.user && meR.data.user.id) || 1;
    const iframe = $('viewAsClientIframe');
    if (iframe) iframe.src = `/agendar?uid=${uid}&t=${Date.now()}`;
    bd.classList.add('open');
  }

  // 2. New "🏛 Gestão" Tab Floating Popover (Fixed positioning so .tabs overflow-x NEVER clips it!)
  function wireGestaoMenu() {
    const btn = $('btnTabGestao');
    const menu = $('gestaoPopoverMenu');
    if (!btn || !menu) return;
    // Move popover to document.body so it floats freely above any overflow container
    document.body.appendChild(menu);
    // Keep only Filiais, Subgerência & Sócios, and Barbeiros inside Gestão (Ver como Cliente stays in top bar!)
    $('gestaoOpenVerCliente')?.remove();

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasHidden = menu.classList.contains('hidden');
      if (wasHidden) {
        const rect = btn.getBoundingClientRect();
        menu.style.position = 'fixed';
        menu.style.top = `${Math.round(rect.bottom + 6)}px`;
        menu.style.left = `${Math.max(10, Math.min(window.innerWidth - 236, Math.round(rect.left)))}px`;
        menu.style.right = 'auto';
        menu.classList.remove('hidden');
      } else {
        menu.classList.add('hidden');
      }
    });
    document.addEventListener('click', (e) => {
      if (!menu.contains(e.target) && e.target !== btn) menu.classList.add('hidden');
    });
    $('gestaoOpenFiliais')?.addEventListener('click', () => {
      menu.classList.add('hidden');
      $('btnOpenBranches')?.click();
    });
    $('gestaoOpenSubgerencia')?.addEventListener('click', () => {
      menu.classList.add('hidden');
      openPartnersQuickModal();
    });
    $('gestaoOpenBarbeiros')?.addEventListener('click', () => {
      menu.classList.add('hidden');
      document.querySelector('[data-tab="equipe"]')?.click();
    });
    $('gestaoOpenInsignias')?.addEventListener('click', () => {
      menu.classList.add('hidden');
      openBadges3DModal();
    });
  }

  async function openPartnersQuickModal() {
    const r = await api('/api/partners');
    let bd = $('modalPartnersQuick');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalPartnersQuick';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9994';
      document.body.appendChild(bd);
    }
    const list = (r.ok && r.data.partners) || [];
    const roleLabels = { socio_gerente: 'Sócio-Gerente', socio: 'Sócio', subgerente_geral: 'Subgerente Geral', subgerente_local: 'Subgerente Local', gerente: 'Gerente' };
    bd.innerHTML = `
      <div class="modal-box" style="max-width:560px;text-align:left;max-height:85vh;overflow-y:auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">🤝 Subgerentes &amp; Sócios Cadastrados (${list.length})</h3>
          <button type="button" id="btnClosePartnersQuick" class="btn btn-sm">✕</button>
        </div>
        <div class="list" style="max-height:280px;overflow-y:auto;margin-bottom:12px;">
          ${list.length ? list.map((p) => `
            <div class="list-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px;">
              <div>
                <strong>${esc(p.name)}</strong> <span class="badge" style="font-size:0.7rem;padding:2px 7px;background:rgba(16,185,129,0.16);border-radius:999px;color:#6ee7b7;">${esc(roleLabels[p.role] || p.role)}</span>
                <div class="muted" style="font-size:0.75rem;">${esc(p.email)} ${p.share_pct > 0 ? `• Participação: ${p.share_pct}%` : ''}</div>
              </div>
              <button type="button" class="btn btn-sm" data-quick-reset="${p.id}">🔑 Nova Senha</button>
            </div>
          `).join('') : '<div class="muted" style="padding:10px;">Nenhum sócio ou subgerente cadastrado ainda.</div>'}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" id="btnGoAddPartnerForm" class="btn btn-primary btn-sm">+ Cadastrar Novo Sócio / Subgerente</button>
        </div>
      </div>
    `;
    bd.classList.remove('hidden');
    $('btnClosePartnersQuick').onclick = () => bd.classList.add('hidden');
    $('btnGoAddPartnerForm').onclick = () => {
      bd.classList.add('hidden');
      document.querySelector('[data-tab="config"]')?.click();
      setTimeout(() => $('partnersCard')?.scrollIntoView({ behavior: 'smooth' }), 180);
    };
    bd.querySelectorAll('[data-quick-reset]').forEach((b) => {
      b.onclick = async () => {
        const rr = await api(`/api/partners/${Number(b.dataset.quickReset)}/reset-password`, { method: 'POST', body: '{}' });
        if (rr.ok) {
          b.textContent = `Nova: ${rr.data.new_password}`;
          b.disabled = true;
        }
      };
    });
  }

  function tierMicroMark(id) {
    if (id === 'enterprise') return '<span class="v34-diamond-pip">◆</span>';
    return '<span class="v34-tier-pip"></span>';
  }

  function boosterMicroTag(id) {
    const tags = {
      turbo_solo: '+SOLO',
      impulso_loja_unica: '+LOJA',
      equipe_canal_pro: '+EQUIPE',
      filial_ponte: '+FILIAL',
      expansao_master: '+MASTER',
      escala_rede: '+REDE'
    };
    return tags[id] || '+TURBO';
  }

  // 3. Upgrade Plans Showcase — v3.7 Fixed Referral Link (Non-Editable + Anti-Self-Referral) + Polished Wave Plans + Fixed Horizontal Capsule Boosters
  function openReferralInviteModal(shopName, refCode) {
    let bd = $('modalReferralInvite');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalReferralInvite';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9997';
      document.body.appendChild(bd);
    }
    const inviteUrl = `${window.location.origin}/?ref=${encodeURIComponent(refCode || 'ULTRABARBER')}&download=1`;
    const fixedMsg = `Meus parabéns! Você recebeu um convite oficial de acesso gratuito ao UltraBarber (15 dias grátis completos). Baixe e ative pelo link: ${inviteUrl}`;
    bd.innerHTML = `
      <div class="modal-box" style="max-width:500px;text-align:left;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">🎁 Link de Convite — Ganhe +15 Dias Grátis</h3>
          <button type="button" id="btnCloseRefModal" class="btn btn-sm">✕</button>
        </div>
        <p class="muted" style="font-size:0.8rem;margin:0 0 10px;">Convide até <strong>5 amigos barbeiros diferentes (contas verificadas)</strong>: ao baixar e usar por pelo menos <strong>15 dias</strong>, você ganha <strong>+15 dias grátis</strong> por amigo. <em>(Auto-indicação é bloqueada automaticamente.)</em></p>
        <label class="field" style="margin-bottom:8px;">Link Oficial de Convite (fixo — abre direto na tela de download/cadastro)
          <div style="display:flex;gap:6px;">
            <input id="refInviteUrlInput" type="text" readonly value="${esc(inviteUrl)}" style="font-family:monospace;font-size:0.78rem;background:rgba(255,255,255,0.04);cursor:default;">
            <button type="button" id="btnCopyRefLink" class="btn btn-primary btn-sm">📋 Copiar Link</button>
          </div>
        </label>
        <div style="background:rgba(16,185,129,0.08);border:1px solid rgba(52,211,153,0.3);border-radius:10px;padding:9px 11px;font-size:0.76rem;color:#d1fae5;margin-bottom:10px;user-select:none;">
          <div style="font-weight:800;color:#6ee7b7;margin-bottom:3px;">🔒 Mensagem fixa do convite (protegida contra edição):</div>
          <div>${esc(fixedMsg)}</div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label class="field" style="margin:0;">Enviar por WhatsApp (número)
              <input id="refWaPhone" type="tel" placeholder="(32) 99999-8888">
            </label>
            <button type="button" id="btnSendRefWa" class="btn btn-sm" style="width:100%;margin-top:6px;background:rgba(16,185,129,0.2);border-color:#34d399;color:#6ee7b7;font-weight:800;">💬 Enviar no WhatsApp</button>
          </div>
          <div>
            <label class="field" style="margin:0;">Enviar por E-mail (vários: Enter ou vírgula)
              <textarea id="refEmailList" rows="1" placeholder="amigo1@email.com, amigo2@email.com" style="min-height:38px;"></textarea>
            </label>
            <button type="button" id="btnSendRefEmail" class="btn btn-sm" style="width:100%;margin-top:6px;background:rgba(56,189,248,0.18);border-color:#38bdf8;color:#7dd3fc;font-weight:800;">✉ Enviar por E-mail</button>
          </div>
        </div>
        <div id="refInviteStatus" class="muted" style="font-size:0.78rem;min-height:18px;"></div>
      </div>
    `;
    bd.classList.remove('hidden');
    $('btnCloseRefModal').onclick = () => bd.classList.add('hidden');
    $('btnCopyRefLink').onclick = () => {
      navigator.clipboard?.writeText(inviteUrl);
      $('refInviteStatus').style.color = '#6ee7b7';
      $('refInviteStatus').textContent = '✓ Link oficial copiado! Pode colar direto no navegador ou enviar ao amigo.';
    };
    $('btnSendRefWa').onclick = () => {
      const digits = ($('refWaPhone').value || '').replace(/\D/g, '');
      const fullNum = digits.length >= 10 ? (digits.startsWith('55') ? digits : '55' + digits) : '';
      const txt = encodeURIComponent(fixedMsg);
      window.open(fullNum ? `https://wa.me/${fullNum}?text=${txt}` : `https://wa.me/?text=${txt}`, '_blank', 'noopener');
      $('refInviteStatus').style.color = '#6ee7b7';
      $('refInviteStatus').textContent = '✓ WhatsApp aberto com o convite oficial!';
    };
    $('btnSendRefEmail').onclick = () => {
      const raw = ($('refEmailList').value || '').trim();
      const emails = raw.split(/[\n,;]+/).map((s) => s.trim()).filter((s) => s.includes('@'));
      if (!emails.length) {
        $('refInviteStatus').style.color = '#fca5a5';
        $('refInviteStatus').textContent = 'Informe pelo menos 1 e-mail válido (ou vários separados por Enter/vírgula).';
        return;
      }
      const subj = encodeURIComponent('Convite Gratuito UltraBarber — 15 dias grátis completos!');
      const body = encodeURIComponent(fixedMsg);
      window.location.href = `mailto:${emails.join(',')}?subject=${subj}&body=${body}`;
      $('refInviteStatus').style.color = '#6ee7b7';
      $('refInviteStatus').textContent = `✓ Convite preparado para ${emails.length} e-mail(s)!`;
    };
  }

  async function renderUpgradedPlansAndBoosters() {
    const host = $('v34PlansAndBoostersHost');
    if (!host) return;
    const [r, meR] = await Promise.all([api('/api/plans'), api('/api/auth/me')]);
    if (!r.ok) return;
    const plans = r.data.plans || [];
    const boosters = r.data.boosters || [];
    const promoLabel = r.data.promo_label || '⚡ Promoção por tempo limitado';
    const currentPlan = (meR.ok && meR.data.user && meR.data.user.plan) || 'free';
    const shopCode = (meR.ok && meR.data.settings && meR.data.settings.shop_access_code) || 'ULTRABARBER';
    const shopName = (meR.ok && meR.data.user && meR.data.user.shop_name) || 'UltraBarber';
    const shortTitles = { free: 'FREE', plus: 'PLUS', pro: 'PRO', master: 'MASTER', enterprise: 'ENTERPRISE' };
    const planNamesMap = { free: 'FREE', plus: 'PLUS', pro: 'PRO', master: 'MASTER', enterprise: 'ENTERPRISE' };
    // Exact color identity requested: Free=Emerald, Plus=Silver, Pro=Bronze, Master=Gold, Enterprise=Black Edition
    const tierVisual = {
      free: { metal: 'metal-emerald', ribbon: '' },
      plus: { metal: 'metal-silver', ribbon: '' },
      pro: { metal: 'metal-bronze', ribbon: '★ MAIS ESCOLHIDO' },
      master: { metal: 'metal-gold', ribbon: '👑 ALTA ESCALA' },
      enterprise: { metal: 'metal-black', ribbon: '◆ BLACK EDITION' }
    };
    const cartSvg = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zm10 0c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2zM7.16 14.26l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49A1 1 0 0 0 20 3.5H5.21l-.94-2H1v2h2l3.6 7.59-1.35 2.44C4.52 14.37 5.48 16 7 16h12v-2H7.42c-.14 0-.25-.11-.26-.24z"/></svg>`;

    host.innerHTML = `
      <div class="v34-plans-header v35-plans-topbar">
        <div class="v35-plans-head-left">
          <span class="v34-promo-pill v35-promo-shimmer">${esc(promoLabel)}</span>
          <span class="muted" style="font-size:0.78rem;">Clique no cartão (ou em ⇄) para girar 180° • Clique no 🛒 para assinar</span>
        </div>
        <div class="v35-billing-switch" role="group" aria-label="Ciclo de cobrança">
          <button type="button" class="v35-bill-btn is-active" data-billing-mode="monthly">Mensal</button>
          <button type="button" class="v35-bill-btn" data-billing-mode="annual">
            Anual <span class="v35-save-pill">-20%</span>
          </button>
          <span class="v35-bill-slider" aria-hidden="true"></span>
        </div>
      </div>

      <div class="v36-plans-grid-fixed5">
        ${plans.map((p) => {
          const vis = tierVisual[p.id] || { metal: 'metal-silver', ribbon: '' };
          const annualCents = p.price_cents > 0 ? Math.round(p.price_cents * 0.8) : 0;
          const topPerks = (p.features || []).slice(0, 3);
          const extraCount = Math.max(0, (p.features || []).length - 3);
          const isFree = p.id === 'free' || p.price_cents === 0;
          const isCurrent = (currentPlan === p.id) || (currentPlan === 'pro_master' && p.id === 'enterprise');
          return `
          <div class="v34-flip-wrap v36-wave-wrap ${vis.metal} ${p.id === 'master' || p.id === 'pro' ? 'is-elevated' : ''}" data-flip-card="1" data-plan-id="${esc(p.id)}" data-monthly-cents="${p.price_cents}" data-annual-cents="${annualCents}" data-orig-cents="${p.original_price_cents || p.price_cents}">
            ${vis.ribbon ? `<div class="v35-floating-ribbon ribbon-${esc(p.id)}">${vis.ribbon}</div>` : ''}
            <div class="v34-flip-inner v36-flip-inner">
              <!-- FRENTE: METALLIC WAVE HEADER + DARK GLOSS BODY + 3D CIRCULAR CART -->
              <article class="v34-flip-face v34-flip-front v36-wave-card ${vis.metal}">
                <span class="v36-glint v36-glint-tl" aria-hidden="true"></span>
                <span class="v36-glint v36-glint-br" aria-hidden="true"></span>
                <div class="v36-wave-header">
                  <button type="button" class="v36-flip-btn" title="Girar 180°">⇄</button>
                  <div class="v36-wave-title">${shortTitles[p.id] || esc(p.name)}</div>
                  ${isCurrent ? '<div class="v36-current-pill">PLANO ATUAL</div>' : `<div class="v36-wave-sub">${esc(p.badge)}</div>`}
                  <div class="v36-wave-price-box">
                    ${p.original_price_cents > p.price_cents ? `<div class="v36-wave-old" data-price-old="1">De ${brl(p.original_price_cents)}</div>` : `<div class="v36-wave-old" data-price-old="1">${isFree ? '15 dias grátis completos' : ''}</div>`}
                    <div class="v36-wave-price" data-price-main="1">${isFree ? 'R$ 0' : brl(p.price_cents)}<span>/mês</span></div>
                  </div>
                </div>
                <div class="v36-wave-body">
                  <ul class="v36-wave-perks">
                    ${topPerks.map((f) => `<li><span class="v36-dot"></span><span>${esc(f)}</span></li>`).join('')}
                    ${extraCount > 0 ? `<li class="v36-more-link">+${extraCount} detalhes — clique p/ girar ⇄</li>` : ''}
                  </ul>
                  <div class="v36-cart-footer">
                    <div class="v36-cart-line"></div>
                    ${isFree
                      ? `<button type="button" class="v36-invite-btn v34-buy-btn" data-open-referral="1" title="Compartilhar link de convite e ganhar +15 dias grátis">🔗 Link de Convite</button>`
                      : `<button type="button" class="v36-cart-circle v34-buy-btn" data-checkout-plan="${esc(p.id)}" data-checkout-name="${esc(shortTitles[p.id] || p.name)}" data-checkout-cents="${p.price_cents}" title="Adicionar Plano ${esc(shortTitles[p.id] || p.name)} ao carrinho">${cartSvg}</button>`}
                  </div>
                </div>
              </article>

              <!-- VERSO (180° — DETALHES COMPLETOS) -->
              <article class="v34-flip-face v34-flip-back v36-wave-card ${vis.metal}">
                <div class="v36-wave-back-head">
                  <strong>${shortTitles[p.id] || esc(p.name)} — Detalhes</strong>
                  <button type="button" class="v36-flip-btn" title="Voltar">✕</button>
                </div>
                <div class="v36-wave-body" style="padding-top:10px;">
                  <ul class="v36-wave-perks">
                    ${(p.features || []).map((f) => `<li><span class="v36-dot"></span><span>${esc(f)}</span></li>`).join('')}
                  </ul>
                  ${p.referral_rule ? `<div class="v34-referral-note" style="margin-top:8px;">🎁 ${esc(p.referral_rule)}</div>` : ''}
                  <div class="v36-cart-footer">
                    <div class="v36-cart-line"></div>
                    ${isFree
                      ? `<button type="button" class="v36-invite-btn v34-buy-btn" data-open-referral="1">🔗 Link de Convite</button>`
                      : `<button type="button" class="v36-cart-circle v34-buy-btn" data-checkout-plan="${esc(p.id)}" data-checkout-name="${esc(shortTitles[p.id] || p.name)}" data-checkout-cents="${p.price_cents}" title="Assinar Plano ${esc(shortTitles[p.id] || p.name)}">${cartSvg}</button>`}
                  </div>
                </div>
              </article>
            </div>
          </div>`;
        }).join('')}
      </div>

      <div class="v34-boosters-section v36-capsules-section">
        <div class="v34-boosters-title-wrap" style="text-align:center;margin-bottom:16px;">
          <div class="v34-boosters-gradient-title">TURBINE SEU PLANO — PACOTES ADICIONAIS</div>
          <p class="muted" style="margin:3px 0 0;font-size:0.78rem;">Clique em qualquer cápsula para girar 180° e ver os detalhes • Clique no 🛒 para adicionar.</p>
        </div>
        <div class="v36-capsules-grid-3x2">
          ${boosters.map((b) => {
            const capMeta = ({
              turbo_solo: { metal: 'metal-emerald', coin: 'FREE', short: 'SOLO' },
              impulso_loja_unica: { metal: 'metal-silver', coin: 'PLUS', short: 'LOJA' },
              equipe_canal_pro: { metal: 'metal-bronze', coin: 'PRO', short: 'EQUIPE' },
              filial_ponte: { metal: 'metal-bronze', coin: 'PRO', short: 'FILIAL' },
              expansao_master: { metal: 'metal-gold', coin: 'MASTER', short: 'EXPANSÃO' },
              escala_rede: { metal: 'metal-black', coin: 'BLACK', short: 'REDE' }
            })[b.id] || { metal: 'metal-silver', coin: 'PACK', short: 'TURBO' };
            const normalizedCur = currentPlan === 'pro_master' ? 'enterprise' : currentPlan === 'empresas' ? 'enterprise' : currentPlan;
            const isLocked = normalizedCur !== b.target_plan && currentPlan !== 'pro_master';
            return `
            <div class="v34-flip-wrap v36-capsule-wrap v38-bevel-pack-wrap ${capMeta.metal} ${isLocked ? 'is-pack-locked' : ''}" data-flip-card="1">
              <div class="v34-flip-inner v36-flip-inner">
                <!-- FRENTE: QUADRADO CHANFRADO COM CARRINHO MAIOR À ESQUERDA + SELO EXCLUSIVO FORTE -->
                <article class="v34-flip-face v34-flip-front v36-capsule-card v38-bevel-pack ${capMeta.metal}">
                  <button type="button" class="v38-big-cart-btn v34-buy-btn" data-checkout-booster="${esc(b.id)}" data-target-plan="${esc(b.target_plan)}" data-checkout-name="${esc(b.name)}" data-checkout-cents="${b.price_cents}" title="${isLocked ? `Bloqueado — exclusivo para quem possui o Plano ${capMeta.coin}` : `Adicionar ${esc(b.name)} ao carrinho`}">
                    ${isLocked ? '<span style="font-size:1.15rem;">🔒</span>' : cartSvg}
                  </button>
                  <div class="v36-cap-mid">
                    <div class="v38-pack-top-tags">
                      <span class="v38-excl-badge">★ ${esc(b.target_label)}</span>
                      <span class="v38-mini-tag">${capMeta.coin} · ${capMeta.short}</span>
                    </div>
                    <div class="v36-cap-name">${esc(b.name)}</div>
                    <div class="v36-cap-price-row">
                      ${b.original_price_cents > b.price_cents ? `<span class="v36-cap-old">De ${brl(b.original_price_cents)}</span>` : ''}
                      <strong class="v36-cap-price">+ ${brl(b.price_cents)}<span>/mês</span></strong>
                      <span class="v36-cap-stars" style="margin:0 0 0 6px;">★★★★★</span>
                    </div>
                  </div>
                  <button type="button" class="v38-pack-flip-mini" title="Ver detalhes (girar 180°)">⇄</button>
                </article>
                <!-- VERSO (180° — EXPLICAÇÃO COMPLETA) -->
                <article class="v34-flip-face v34-flip-back v36-capsule-card v38-bevel-pack v36-cap-back ${capMeta.metal}">
                  <div class="v36-cap-back-body">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
                      <strong style="font-size:0.82rem;color:#f8fafc;">${esc(b.name)} <span class="v38-excl-badge" style="margin-left:4px;">★ ${esc(b.target_label)}</span></strong>
                      <button type="button" class="v38-pack-flip-mini" title="Voltar">✕</button>
                    </div>
                    <div style="font-size:0.74rem;font-weight:700;color:#e2e8f0;line-height:1.3;margin-bottom:3px;">${esc(b.summary)}</div>
                    <div style="font-size:0.69rem;color:#94a3b8;line-height:1.3;">${esc(b.details)}</div>
                  </div>
                  <button type="button" class="v38-big-cart-btn v34-buy-btn" style="width:46px;height:46px;" data-checkout-booster="${esc(b.id)}" data-target-plan="${esc(b.target_plan)}" data-checkout-name="${esc(b.name)}" data-checkout-cents="${b.price_cents}" title="Adicionar ${esc(b.name)}">${isLocked ? '🔒' : cartSvg}</button>
                </article>
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
    `;

    // Interactive Mensal / Anual Toggle
    const billSwitch = host.querySelector('.v35-billing-switch');
    if (billSwitch) {
      billSwitch.querySelectorAll('[data-billing-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const isAnnual = btn.dataset.billingMode === 'annual';
          billSwitch.classList.toggle('is-annual', isAnnual);
          billSwitch.querySelectorAll('[data-billing-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
          host.querySelectorAll('[data-plan-id]').forEach((wrap) => {
            const monthly = Number(wrap.dataset.monthlyCents || 0);
            const annual = Number(wrap.dataset.annualCents || 0);
            const orig = Number(wrap.dataset.origCents || monthly);
            const chosen = isAnnual ? annual : monthly;
            const mainEl = wrap.querySelector('[data-price-main]');
            const oldEl = wrap.querySelector('[data-price-old]');
            if (mainEl) {
              mainEl.innerHTML = `${chosen === 0 ? 'R$ 0' : brl(chosen)}<span>/mês${isAnnual && chosen > 0 ? ' • anual' : ''}</span>`;
            }
            if (oldEl && monthly > 0) {
              oldEl.textContent = isAnnual ? `De ${brl(monthly)}/mês (-20%)` : (orig > monthly ? `De ${brl(orig)}` : '');
            }
            wrap.querySelectorAll('[data-checkout-plan]').forEach((cb) => {
              cb.dataset.checkoutCents = String(chosen);
            });
          });
        });
      });
    }

    host.querySelectorAll('[data-flip-card]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.v34-buy-btn')) return;
        card.classList.toggle('is-flipped');
      });
    });

    host.querySelectorAll('[data-open-referral]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openReferralInviteModal(shopName, shopCode);
      });
    });

    host.querySelectorAll('[data-checkout-plan]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.dataset.checkoutPlan;
        const name = btn.dataset.checkoutName;
        const cents = Number(btn.dataset.checkoutCents || 0);
        openPlanCheckoutModal({ itemType: 'plan', itemId: pid, itemName: `Plano ${name}`, amountCents: cents });
      });
    });

    host.querySelectorAll('[data-checkout-booster]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = btn.dataset.targetPlan;
        const bid = btn.dataset.checkoutBooster;
        const name = btn.dataset.checkoutName;
        const cents = Number(btn.dataset.checkoutCents || 0);
        const normalizedCur = currentPlan === 'pro_master' ? 'enterprise' : currentPlan === 'empresas' ? 'enterprise' : currentPlan;
        if (normalizedCur !== target && currentPlan !== 'pro_master') {
          openPlanCheckoutModal({
            itemType: 'locked_booster',
            itemId: bid,
            itemName: name,
            requiredPlanId: target,
            requiredPlanName: planNamesMap[target] || target,
            amountCents: cents
          });
          return;
        }
        openPlanCheckoutModal({ itemType: 'booster', itemId: bid, itemName: `Pacote ${name}`, amountCents: cents });
      });
    });
  }

  // Dedicated Sleek Dark Luxury In-App Checkout Modal (Tracked Pix TXID + QR Code — ZERO ugly browser alerts!)
  async function openPlanCheckoutModal(opts) {
    let bd = $('modalPlanCheckout');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalPlanCheckout';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9996';
      document.body.appendChild(bd);
    }
    bd.classList.remove('hidden');

    if (opts.itemType === 'locked_booster') {
      bd.innerHTML = `
        <div class="modal-box" style="max-width:440px;text-align:center;">
          <div style="font-size:2rem;margin-bottom:6px;">🔒</div>
          <h3 style="margin:0 0 8px;">Pacote vinculado ao plano ${esc(opts.requiredPlanName)}</h3>
          <p class="muted" style="font-size:0.84rem;margin-bottom:14px;">O pacote adicional <strong>${esc(opts.itemName)}</strong> é exclusivo para quem possui o plano <strong>${esc(opts.requiredPlanName)}</strong> ativo.</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" id="btnCheckoutGoReqPlan" class="btn btn-primary btn-sm">Assinar Plano ${esc(opts.requiredPlanName)} agora →</button>
            <button type="button" id="btnClosePlanCheckout" class="btn btn-sm">Fechar</button>
          </div>
        </div>
      `;
      $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
      $('btnCheckoutGoReqPlan').onclick = () => {
        const planBtn = document.querySelector(`[data-checkout-plan="${opts.requiredPlanId}"]`);
        if (planBtn) planBtn.click();
        else bd.classList.add('hidden');
      };
      return;
    }

    if (opts.amountCents === 0) {
      bd.innerHTML = `
        <div class="modal-box" style="max-width:440px;text-align:center;">
          <div style="font-size:2rem;margin-bottom:6px;">🎁</div>
          <h3 style="margin:0 0 8px;">Plano FREE Ativo</h3>
          <p class="muted" style="font-size:0.84rem;margin-bottom:14px;">Você já tem <strong>15 dias grátis completos</strong>! Convide até 5 amigos barbeiros — quando cada amigo usar por pelo menos 15 dias e avaliar, você ganha <strong>+15 dias grátis</strong> por amigo.</p>
          <button type="button" id="btnClosePlanCheckout" class="btn btn-primary btn-sm">Entendi ✓</button>
        </div>
      `;
      $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
      return;
    }

    bd.innerHTML = `<div class="modal-box" style="max-width:460px;text-align:center;"><p class="muted">Gerando checkout Pix rastreável...</p></div>`;
    const r = await api('/api/plans/checkout', {
      method: 'POST',
      body: JSON.stringify({ item_type: opts.itemType, item_id: opts.itemId })
    });
    if (!r.ok) {
      bd.innerHTML = `<div class="modal-box" style="max-width:440px;text-align:center;"><p style="color:#fca5a5;">${esc(r.data.error || 'Erro ao gerar checkout.')}</p><button type="button" id="btnClosePlanCheckout" class="btn btn-sm">Fechar</button></div>`;
      $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
      return;
    }

    const d = r.data;
    const brlVal = (Number(d.amount_cents || 0) / 100).toFixed(2);
    const paypalEmail = 'isaiasmariano148@gmail.com';
    const paypalUrl = `https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=${encodeURIComponent(paypalEmail)}&item_name=${encodeURIComponent('UltraBarber - ' + d.item_name)}&amount=${encodeURIComponent(brlVal)}&currency_code=BRL&custom=${encodeURIComponent(d.txid || '')}`;
    bd.innerHTML = `
      <div class="modal-box" style="max-width:490px;text-align:center;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <h3 style="margin:0;">🛒 Checkout — ${esc(d.item_name)}</h3>
          <button type="button" id="btnClosePlanCheckout" class="btn btn-sm">✕</button>
        </div>
        <div style="font-size:1.45rem;font-weight:900;color:#6ee7b7;margin-bottom:8px;">${brl(d.amount_cents)}<span style="font-size:0.8rem;color:#94a3b8;font-weight:500;">/mês</span></div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:12px;">
          <button type="button" class="btn btn-sm btn-primary" data-pay-tab="pix">💠 Pix</button>
          <button type="button" class="btn btn-sm" data-pay-tab="card">💳 Cartão</button>
          <button type="button" class="btn btn-sm" data-pay-tab="paypal">🅿️ PayPal</button>
        </div>

        <div id="payPanePix">
          <div class="muted" style="font-size:0.76rem;margin-bottom:10px;">Código Pix (TXID): <strong style="color:#fde68a;">${esc(d.txid)}</strong> • Favorecido: ${esc(d.recipient)}</div>
          <div style="background:#fff;padding:10px;border-radius:14px;display:inline-block;margin-bottom:10px;">${d.qr_svg}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <button type="button" id="btnCopyCheckoutPix" class="btn btn-sm" style="width:100%;">📋 Copiar Código Pix (Copia e Cola)</button>
            <button type="button" id="btnConfirmCheckoutPix" class="btn btn-primary" style="width:100%;">✓ Já efetuei o Pix — Registrar &amp; Rastrear Ativação</button>
          </div>
        </div>

        <div id="payPaneCard" class="hidden" style="text-align:left;padding:10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.1);margin-bottom:8px;">
          <div style="font-weight:800;margin-bottom:6px;">💳 Cartão de Crédito / Débito (Mercado Pago · Stripe · InfinitePay)</div>
          <p class="muted" style="font-size:0.78rem;margin:0 0 10px;">Pague com cartão de crédito em ambiente criptografado com confirmação vinculada ao rastreio <strong>${esc(d.txid)}</strong>. Na Play Store Android, o pagamento também é processado via Google Play Billing.</p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <a href="${paypalUrl}" target="_blank" rel="noopener" class="btn btn-primary" style="text-align:center;text-decoration:none;">💳 Pagar ${brl(d.amount_cents)} com Cartão (Checkout Seguro) →</a>
            <button type="button" id="btnConfirmCheckoutCard" class="btn btn-sm">✓ Já paguei no Cartão — Registrar Ativação (${esc(d.txid)})</button>
          </div>
        </div>

        <div id="payPanePaypal" class="hidden" style="text-align:left;padding:10px;border-radius:12px;background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.28);margin-bottom:8px;">
          <div style="font-weight:800;margin-bottom:6px;color:#7dd3fc;">🅿️ PayPal (Conta Verificada do Proprietário)</div>
          <p class="muted" style="font-size:0.78rem;margin:0 0 10px;">Pague direto pela sua conta PayPal ou cartão internacional vinculado ao PayPal com proteção ao comprador. Rastreio: <strong>${esc(d.txid)}</strong>.</p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <a href="${paypalUrl}" target="_blank" rel="noopener" class="btn btn-primary" style="text-align:center;text-decoration:none;background:#0070ba;border-color:#38bdf8;color:#fff;">🅿️ Pagar ${brl(d.amount_cents)} via PayPal →</a>
            <button type="button" id="btnConfirmCheckoutPaypal" class="btn btn-sm">✓ Já concluí no PayPal — Registrar Ativação (${esc(d.txid)})</button>
          </div>
        </div>

        <div id="checkoutConfirmStatus" class="muted" style="font-size:0.78rem;margin-top:8px;"></div>
      </div>
    `;
    bd.querySelectorAll('[data-pay-tab]').forEach((tabBtn) => {
      tabBtn.onclick = () => {
        const mode = tabBtn.dataset.payTab;
        bd.querySelectorAll('[data-pay-tab]').forEach((b) => b.classList.toggle('btn-primary', b === tabBtn));
        $('payPanePix')?.classList.toggle('hidden', mode !== 'pix');
        $('payPaneCard')?.classList.toggle('hidden', mode !== 'card');
        $('payPanePaypal')?.classList.toggle('hidden', mode !== 'paypal');
      };
    });
    const confirmPayment = async (label, btnEl) => {
      const cr = await api(`/api/plans/checkout/${d.checkout_id}/confirm`, { method: 'POST', body: JSON.stringify({ receipt_note: `${label} TXID ${d.txid}` }) });
      if (cr.ok) {
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = '✓ Pagamento Registrado em Verificação'; }
        $('checkoutConfirmStatus').style.color = '#6ee7b7';
        $('checkoutConfirmStatus').textContent = `Rastreio ${d.txid} (${label}) salvo na auditoria! Ativação automática assim que confirmado.`;
      }
    };
    $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
    $('btnCopyCheckoutPix').onclick = () => {
      navigator.clipboard?.writeText(d.br_code).then(() => {
        $('checkoutConfirmStatus').style.color = '#6ee7b7';
        $('checkoutConfirmStatus').textContent = '✓ Código Pix copiado! Pague no app do seu banco e clique em confirmar.';
      });
    };
    $('btnConfirmCheckoutPix').onclick = () => confirmPayment('Pix enviado', $('btnConfirmCheckoutPix'));
    $('btnConfirmCheckoutCard').onclick = () => confirmPayment('Cartão de Crédito', $('btnConfirmCheckoutCard'));
    $('btnConfirmCheckoutPaypal').onclick = () => confirmPayment('PayPal', $('btnConfirmCheckoutPaypal'));
  }

  // 4. Dual Podium (Top 3 Barbeiros — Right Half with 180° Click-to-Flip Cards showing 3D Badges + Print!)
  async function renderTop3BarbersPodium() {
    const host = $('top3BarbersPodiumHost');
    if (!host) return;
    const r = await api('/api/rankings/barbers');
    if (!r.ok) return;
    const period = host.dataset.period || 'month';
    const metric = host.dataset.metric || 'cuts';
    const key = `${period}_${metric}`;
    const list = r.data[key] || [];
    const crowns = ['/podium-crown-1st.jpg', '/podium-trophy-2nd.jpg', '/podium-trophy-3rd.jpg'];
    const places = ['1º Lugar', '2º Lugar', '3º Lugar'];
    const sampleBadges = ['/badges/badge-scissors.jpg', '/badges/badge-clipper.jpg', '/badges/badge-lion.jpg', '/badges/badge-crown.jpg'];

    host.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
        <strong style="font-size:0.95rem;color:#fde68a;">✂ Top 3 Barbeiros</strong>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm ${period === 'month' ? 'btn-primary' : ''}" data-bp="month">Mês</button>
          <button type="button" class="btn btn-sm ${period === 'year' ? 'btn-primary' : ''}" data-bp="year">Ano</button>
          <button type="button" class="btn btn-sm ${metric === 'cuts' ? 'btn-primary' : ''}" data-bm="cuts">Atendimentos</button>
          <button type="button" class="btn btn-sm ${metric === 'revenue' ? 'btn-primary' : ''}" data-bm="revenue">Faturamento</button>
        </div>
      </div>
      <div class="v34-barber-podium-grid">
        ${[0, 1, 2].map((i) => {
          const b = list[i];
          return `
            <div class="v34-flip-wrap v34-podium-flip" data-podium-flip="1">
              <div class="v34-flip-inner">
                <div class="v34-flip-face v34-flip-front v34-podium-slot v34-plaque-card rank-${i + 1}">
                  <img src="${crowns[i]}" alt="${places[i]}" class="v34-podium-trophy" />
                  <div class="v34-podium-place">${places[i]}</div>
                  <div class="v34-podium-name">${b ? esc(b.name) : '—'}</div>
                  <div class="v34-podium-stat">${b ? (metric === 'cuts' ? `${b.period_cuts} cortes` : brl(b.period_revenue_cents)) : 'Sem registro'}</div>
                  <div class="v34-flip-hint" style="margin-top:4px;">⇄ Clique p/ insígnias</div>
                </div>
                <div class="v34-flip-face v34-flip-back v34-podium-slot v34-plaque-card rank-${i + 1}">
                  <div style="display:flex;justify-content:space-between;align-items:center;width:100%;">
                    <strong style="font-size:0.72rem;color:#fde68a;">${b ? esc(b.name) : places[i]}</strong>
                    <button type="button" class="v34-flip-icon-btn" style="width:20px;height:20px;font-size:0.68rem;">✕</button>
                  </div>
                  <div style="display:flex;justify-content:center;gap:4px;margin:4px 0;">
                    ${sampleBadges.slice(0, 3).map((ic) => `<img src="${ic}" style="width:26px;height:26px;border-radius:6px;object-fit:cover;border:1px solid rgba(251,191,36,0.5);">`).join('')}
                  </div>
                  <div style="font-size:0.68rem;color:#cbd5e1;">${b ? `Destaque (${period === 'month' ? 'Mês' : 'Ano'}): ${b.period_cuts} atend. · ${brl(b.period_revenue_cents)}` : 'Aguardando atendimentos'}</div>
                  ${b ? `<button type="button" class="btn btn-sm v34-buy-btn" style="font-size:0.66rem;padding:3px 7px;margin-top:4px;" onclick="window.print()">🖨 Imprimir</button>` : ''}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    host.querySelectorAll('[data-bp]').forEach((b) => { b.onclick = () => { host.dataset.period = b.dataset.bp; renderTop3BarbersPodium(); }; });
    host.querySelectorAll('[data-bm]').forEach((b) => { b.onclick = () => { host.dataset.metric = b.dataset.bm; renderTop3BarbersPodium(); }; });
    host.querySelectorAll('[data-podium-flip]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.v34-buy-btn')) return;
        card.classList.toggle('is-flipped');
      });
    });

    // Also upgrade the inline 3D Badges Showcase below the split podium (20 sculpted 3D high-relief badges!)
    upgradeInline3DBadgesShowcase();
  }

  function upgradeInline3DBadgesShowcase() {
    const box = $('insigniasShowcaseBox');
    if (!box) return;
    const all20 = [
      { title: 'Iniciante (1–50)', tier: 'bronze', icon: '/badges/badge-scissors.jpg' },
      { title: 'Constante (100)', tier: 'bronze', icon: '/badges/badge-clipper.jpg' },
      { title: 'Ritmo Forte (150)', tier: 'bronze', icon: '/badges/badge-comb-scissors.jpg' },
      { title: 'Dedicado (200)', tier: 'bronze', icon: '/badges/badge-razor.jpg' },
      { title: 'Promissor (250)', tier: 'silver', icon: '/badges/badge-barber-pole.jpg' },
      { title: 'Profissional (300)', tier: 'silver', icon: '/badges/badge-rocket.svg' },
      { title: 'Ágil (400)', tier: 'silver', icon: '/badges/badge-dollar.jpg' },
      { title: 'Veterano (500)', tier: 'silver', icon: '/badges/badge-bear.jpg' },
      { title: 'Especialista (600)', tier: 'gold', icon: '/badges/badge-tiger.jpg' },
      { title: 'Precisão (800)', tier: 'gold', icon: '/badges/badge-lion.jpg' },
      { title: 'Ascensão (1.000)', tier: 'gold', icon: '/badges/badge-crown.jpg' },
      { title: 'Mestre (1.400)', tier: 'gold', icon: '/badges/badge-barber-pole.jpg' },
      { title: 'Dominante (1.800)', tier: 'emerald', icon: '/badges/badge-scissors.jpg' },
      { title: 'Força Bruta (2.200)', tier: 'emerald', icon: '/badges/badge-bear.jpg' },
      { title: 'Garra Tigre (2.600)', tier: 'emerald', icon: '/badges/badge-tiger.jpg' },
      { title: 'Fera no Corte (3.500)', tier: 'diamond', icon: '/badges/badge-lion.jpg' },
      { title: 'Elite Vendas (4.500)', tier: 'diamond', icon: '/badges/badge-dollar.jpg' },
      { title: 'Lenda (5.000)', tier: 'diamond', icon: '/badges/badge-crown.jpg' },
      { title: 'Ícone (7.500)', tier: 'diamond', icon: '/badges/badge-rocket.svg' },
      { title: 'Supremo (10.000)', tier: 'diamond', icon: '/badges/badge-ultrabarber.png' }
    ];
    box.classList.remove('hidden');
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:0.86rem;color:#fde68a;">🏅 Coleção Oficial — 20 Insígnias 3D em Alto Relevo (1–50 até 10.000 cortes)</strong>
        <span class="muted" style="font-size:0.72rem;">Bronze → Prata → Ouro → Esmeralda → Diamante</span>
      </div>
      <div class="v34-badges-20-strip">
        ${all20.map((b) => `
          <div class="v34-b20-item tier-${b.tier}" title="${esc(b.title)}">
            <img src="${b.icon}" alt="${esc(b.title)}" loading="lazy" />
            <span>${esc(b.title)}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  // 5. 3D High-Relief Badges Modal (Owner Revenue Milestones + Barber Cut Milestones up to 10.000!)
  async function openBadges3DModal() {
    const r = await api('/api/badges/summary');
    if (!r.ok) return;
    let bd = $('modalBadges3D');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalBadges3D';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9994';
      document.body.appendChild(bd);
    }
    const unlockedCount = (r.data.owner_badges || []).filter((x) => x.unlocked).length;
    bd.innerHTML = `
      <div class="modal-box" style="max-width:660px;text-align:left;max-height:88vh;overflow-y:auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">🏅 Insígnias 3D em Alto Relevo — ${esc(r.data.owner_name)}</h3>
          <button type="button" id="btnCloseBadges3D" class="btn btn-sm">✕</button>
        </div>
        <p class="muted" style="font-size:0.83rem;margin-top:0;">Faturamento acumulado sob sua gestão: <strong style="color:#6ee7b7;">${brl(r.data.total_revenue_cents)}</strong> (${unlockedCount}/8 insígnias de gestão conquistadas)</p>
        <div class="v34-badges-rack">
          ${(r.data.owner_badges || []).map((b) => `
            <div class="v34-badge-3d ${b.unlocked ? 'is-unlocked' : 'is-locked'}" title="${esc(b.desc)}">
              <img src="${esc(b.icon)}" alt="${esc(b.title)}" />
              <div class="v34-b3d-title">${esc(b.title)}</div>
              <div class="v34-b3d-sub">${b.unlocked ? '✓ Conquistada!' : esc(b.desc)}</div>
            </div>
          `).join('')}
        </div>
        <h4 style="margin:16px 0 8px;">✂ Trilha de Insígnias dos Barbeiros (1–50 até 10.000 cortes)</h4>
        <div class="v34-badges-rack">
          ${(r.data.barber_tiers || []).map((t) => `
            <div class="v34-badge-3d is-unlocked">
              <img src="${esc(t.icon)}" alt="${esc(t.title)}" />
              <div class="v34-b3d-title">${esc(t.title)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    bd.classList.remove('hidden');
    $('btnCloseBadges3D').onclick = () => bd.classList.add('hidden');
  }

  // 6. Clientes: Dedicated Search + Client Dossier Modal + Safe Bulk Importer (CSV / vCard / Smart Text)
  async function loadClientSearchBox() {
    const inp = $('v34ClientSearchInput');
    const listEl = $('v34ClientSearchList');
    if (!inp || !listEl) return;
    const q = inp.value.trim();
    const r = await api(`/api/clients${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    if (!r.ok) return;
    const clients = r.data.clients || [];
    if (!clients.length) {
      listEl.innerHTML = '<div class="muted" style="padding:10px;font-size:0.82rem;">Nenhum cliente encontrado.</div>';
      return;
    }
    listEl.innerHTML = clients.map((c) => `
      <div class="list-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;cursor:pointer;" data-open-cli="${c.id}">
        <div>
          <strong>${esc(c.name)}</strong> <span class="muted" style="font-size:0.75rem;">${esc(c.client_code || `#${c.id}`)}</span>
          <div class="muted" style="font-size:0.76rem;">${esc(c.phone || 'Sem telefone')} ${c.pending_cents > 0 ? `• <span style="color:#fca5a5;">Fiado: ${brl(c.pending_cents)}</span>` : ''}</div>
        </div>
        <button type="button" class="btn btn-sm">Abrir Ficha →</button>
      </div>
    `).join('');
    listEl.querySelectorAll('[data-open-cli]').forEach((row) => {
      row.onclick = () => openClientDossier(Number(row.dataset.openCli));
    });
  }

  async function openClientDossier(cid) {
    const r = await api(`/api/clients/${cid}/history`);
    if (!r.ok) return;
    const c = r.data.client;
    const sales = r.data.sales || [];
    const totalSpent = sales.reduce((acc, s) => acc + (s.total_cents || 0), 0);
    const visits = Number(c.total_visits || 0);
    const cliBadge = visits >= 50
      ? { title: 'Cliente Lenda', icon: '/badges/badge-crown.jpg' }
      : visits >= 25
        ? { title: 'Cliente Fera', icon: '/badges/badge-lion.jpg' }
        : visits >= 10
          ? { title: 'Cliente VIP Ouro', icon: '/badges/badge-barber-pole.jpg' }
          : visits >= 5
            ? { title: 'Cliente Fiel', icon: '/badges/badge-clipper.jpg' }
            : { title: 'Cliente Iniciante', icon: '/badges/badge-scissors.jpg' };

    let bd = $('modalClientDossier');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalClientDossier';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9993';
      document.body.appendChild(bd);
    }
    bd.innerHTML = `
      <div class="modal-box" style="max-width:560px;text-align:left;max-height:86vh;overflow-y:auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:12px;">
            ${c.avatar_data_url
              ? `<img src="${esc(c.avatar_data_url)}" alt="${esc(c.name)}" style="width:52px;height:52px;border-radius:12px;object-fit:cover;border:1.5px solid #d4a64a;">`
              : `<div style="width:52px;height:52px;border-radius:12px;background:rgba(16,185,129,0.16);border:1.5px solid #10b981;display:grid;place-items:center;font-weight:900;font-size:1.1rem;color:#6ee7b7;">${esc((c.name || 'C').slice(0, 1).toUpperCase())}</div>`}
            <div>
              <h3 style="margin:0;">${esc(c.name)}</h3>
              <div class="muted" style="font-size:0.76rem;">Código: <strong>${esc(c.client_code || `CLI-${c.id}`)}</strong></div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <div style="display:flex;align-items:center;gap:6px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.38);border-radius:10px;padding:4px 8px;" title="Insígnia do Cliente">
              <img src="${cliBadge.icon}" alt="${cliBadge.title}" style="width:30px;height:30px;border-radius:7px;object-fit:cover;">
              <span style="font-size:0.72rem;font-weight:800;color:#fde68a;">${cliBadge.title}</span>
            </div>
            <button type="button" id="btnCloseCliDossier" class="btn btn-sm">✕</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:0.82rem;background:rgba(255,255,255,0.04);padding:10px;border-radius:10px;margin-bottom:12px;">
          <div><strong>WhatsApp:</strong> ${esc(c.phone || '—')}</div>
          <div><strong>2º Telefone:</strong> ${esc(c.phone2 || '—')}</div>
          <div><strong>Aniversário:</strong> ${esc(c.birthday || '—')}</div>
          <div><strong>Visitas / Pontos:</strong> ${c.total_visits} visitas · ${c.loyalty_points} pts</div>
          <div><strong>Total Investido:</strong> <strong style="color:#6ee7b7;">${brl(totalSpent)}</strong></div>
          <div><strong>Preferência:</strong> ${esc(c.notes || '—')}</div>
        </div>
        <h4 style="margin:0 0 8px;">Histórico de Cortes &amp; Pagamentos (${sales.length}) <span class="muted" style="font-weight:400;font-size:0.75rem;">(role para ver mais)</span></h4>
        <div class="list" style="max-height:200px;overflow-y:auto;">
          ${sales.length ? sales.map((s) => `
            <div class="list-item" style="display:flex;justify-content:space-between;font-size:0.8rem;padding:7px 9px;">
              <div><strong>${esc(s.created_at.slice(0, 10).split('-').reverse().join('/'))}</strong> • ${esc(s.barber_name || 'Barbeiro')} (${esc(s.payment_method)})</div>
              <strong style="color:${s.payment_status === 'pendente' ? '#fca5a5' : '#6ee7b7'};">${brl(s.total_cents)}</strong>
            </div>
          `).join('') : '<div class="muted" style="font-size:0.82rem;">Nenhum atendimento concluído ainda.</div>'}
        </div>
      </div>
    `;
    bd.classList.remove('hidden');
    $('btnCloseCliDossier').onclick = () => bd.classList.add('hidden');
  }

  function openSafeClientImporter() {
    let bd = $('modalImportClients');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalImportClients';
      bd.className = 'modal-backdrop';
      bd.style.zIndex = '9994';
      document.body.appendChild(bd);
    }
    bd.innerHTML = `
      <div class="modal-box" style="max-width:560px;text-align:left;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">📥 Importar Clientes com Segurança (LGPD &amp; Play Store)</h3>
          <button type="button" id="btnCloseImportCli" class="btn btn-sm">✕</button>
        </div>
        <p class="muted" style="font-size:0.8rem;margin-top:0;">Importe de <strong>CSV/Excel</strong> (AppBarber, Booksy, Trinks, Google Contatos), arquivo <strong>.vcf (Agenda)</strong> ou <strong>cole a lista</strong> (1 cliente por linha: <code>Nome, Telefone, E-mail</code>). Duplicados e números inválidos são filtrados automaticamente.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <label class="btn btn-sm btn-primary" style="cursor:pointer;">📄 Carregar CSV / VCF
            <input type="file" id="importCliFile" accept=".csv,.vcf,.txt" style="display:none;">
          </label>
          <button type="button" id="btnPickPhoneContacts" class="btn btn-sm">📱 Agenda do Celular</button>
        </div>
        <textarea id="importCliText" rows="5" style="width:100%;border-radius:10px;padding:8px;font-size:0.82rem;background:rgba(0,0,0,0.25);color:inherit;border:1px solid rgba(255,255,255,0.14);" placeholder="João Silva, (32) 99999-1111, joao@email.com&#10;Carlos Souza, 32988882222"></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;">
          <span id="importCliStatus" class="muted" style="font-size:0.8rem;"></span>
          <button type="button" id="btnRunClientImport" class="btn btn-primary btn-sm">Importar Agora</button>
        </div>
      </div>
    `;
    bd.classList.remove('hidden');
    $('btnCloseImportCli').onclick = () => bd.classList.add('hidden');
    $('importCliFile').onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result || '');
        if (f.name.toLowerCase().endsWith('.vcf')) {
          const cards = raw.split(/END:VCARD/i);
          const lines = [];
          for (const card of cards) {
            const fn = (card.match(/FN[^:]*:([^\r\n]+)/i) || [])[1];
            const tel = (card.match(/TEL[^:]*:([^\r\n]+)/i) || [])[1];
            const em = (card.match(/EMAIL[^:]*:([^\r\n]+)/i) || [])[1] || '';
            if (fn && tel) lines.push(`${fn.trim()}, ${tel.trim()}, ${em.trim()}`);
          }
          $('importCliText').value = lines.join('\n');
        } else {
          $('importCliText').value = raw;
        }
      };
      reader.readAsText(f);
    };
    $('btnPickPhoneContacts').onclick = async () => {
      if (!('contacts' in navigator) || !navigator.contacts.select) {
        $('importCliStatus').textContent = 'No computador, exporte os contatos do Google como .vcf ou .csv e carregue acima.';
        return;
      }
      try {
        const picked = await navigator.contacts.select(['name', 'tel', 'email'], { multiple: true });
        $('importCliText').value = picked.map((p) => `${(p.name || [''])[0]}, ${(p.tel || [''])[0]}, ${(p.email || [''])[0]}`).join('\n');
      } catch {}
    };
    $('btnRunClientImport').onclick = async () => {
      const lines = $('importCliText').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const clients = lines.map((line) => {
        const parts = line.split(/[;,\t]+/).map((x) => x.trim());
        return { name: parts[0] || '', phone: parts[1] || '', email: parts[2] || '' };
      }).filter((c) => c.name && !/^nome$/i.test(c.name));
      const r = await api('/api/clients/import', { method: 'POST', body: JSON.stringify({ clients }) });
      if (r.ok) {
        $('importCliStatus').style.color = '#6ee7b7';
        $('importCliStatus').textContent = `✓ ${r.data.imported} importado(s) (${r.data.skipped} duplicado(s)/inválido(s) ignorados).`;
        loadClientSearchBox();
      } else {
        $('importCliStatus').style.color = '#fca5a5';
        $('importCliStatus').textContent = r.data.error || 'Erro ao importar.';
      }
    };
  }

  // 7. Clickable Security & Trust Badges Bar
  function injectClickableSecurityBadges() {
    const target = $('v34SecurityTrustBar');
    if (!target) return;
    target.innerHTML = `
      <a class="v34-sec-pill" href="https://ultrabarber-app.vercel.app" target="_blank" rel="noopener" title="Conexão criptografada HTTPS / TLS 1.3">🔒 Site Blindado HTTPS ↗</a>
      <a class="v34-sec-pill" href="/privacidade.html" target="_blank" rel="noopener">🛡 Conformidade LGPD ↗</a>
      <a class="v34-sec-pill" href="/termos.html" target="_blank" rel="noopener">📜 Termos &amp; Segurança ↗</a>
      <a class="v34-sec-pill" href="https://play.google.com/store/apps/details?id=br.com.nexus.ultrabarber.twa" target="_blank" rel="noopener">▶ Google Play Verificado ↗</a>
      <span class="v34-sec-pill" title="Padrão Oficial Banco Central CRC-16">⚡ Pix EMV BACEN CRC-16</span>
    `;
  }

  // 8. Global Seasonality (Dec 15–25 Christmas disappears Dec 26 00:00 | Jan 1–10 Dynamic New Year) + Clean Logged-Out Topbar
  function applyGlobalSeasonality() {
    const now = new Date();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const isXmas = (m === 12 && d >= 15 && d <= 25);
    const isNy = (m === 1 && d >= 1 && d <= 10);
    const hat = $('ubSantaHat');
    if (hat && !isXmas) hat.classList.add('hidden');
    const winter = $('topbarWinterScene');
    if (winter && !isXmas) winter.style.display = 'none';
    if (isNy && $('hppNewYearYear')) $('hppNewYearYear').textContent = `Feliz ${now.getFullYear()}`;

    // Sync logged-out clean topbar state (hides Ver como Cliente, Tour, Notifications, Shop Name before login!)
    const syncAuthBody = () => {
      const authEl = $('authView');
      const isLoggedOut = authEl && !authEl.classList.contains('hidden');
      document.body.classList.toggle('ub-logged-out', Boolean(isLoggedOut));
    };
    syncAuthBody();
    const authEl = $('authView');
    if (authEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncAuthBody).observe(authEl, { attributes: true, attributeFilter: ['class'] });
    }
    // Ensure Back buttons & Register links ALWAYS switch cleanly
    $('btnGoToRegister')?.addEventListener('click', () => $('tabAuthRegister')?.click());
    $('btnBackToLoginFromReg')?.addEventListener('click', () => $('tabAuthLogin')?.click());
    $('btnCancelRecover')?.addEventListener('click', () => {
      $('recoverForm')?.classList.add('hidden');
      $('partnerLoginForm')?.classList.add('hidden');
      $('loginForm')?.classList.remove('hidden');
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireGestaoMenu();
    injectClickableSecurityBadges();
    applyGlobalSeasonality();

    $('btnOpenViewAsClient')?.addEventListener('click', openViewAsClientModal);
    $('btnOpenBadges3D')?.addEventListener('click', openBadges3DModal);
    // Scroll DIRECTLY to the Plans Purchase section when clicking "👑 Ver Planos & Descontos →"
    $('btnHomeOpenPlans')?.addEventListener('click', () => {
      setTimeout(() => $('v34PlansAndBoostersHost')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 180);
    });
    $('v34ClientSearchInput')?.addEventListener('input', () => { clearTimeout(window._csT); window._csT = setTimeout(loadClientSearchBox, 180); });
    $('btnOpenImportClients')?.addEventListener('click', openSafeClientImporter);

    // Toggle client_can_pick_barber wired to /api/settings
    $('cpClientCanPickBarber')?.addEventListener('change', async () => {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ client_can_pick_barber: $('cpClientCanPickBarber').checked }) });
    });

    setTimeout(() => {
      renderUpgradedPlansAndBoosters();
      renderTop3BarbersPodium();
      loadClientSearchBox();
    }, 850);

    document.querySelectorAll('[data-tab="config"], [data-tab="clientes"], [data-tab="comanda"]').forEach((t) => {
      t.addEventListener('click', () => setTimeout(() => {
        renderUpgradedPlansAndBoosters();
        renderTop3BarbersPodium();
        loadClientSearchBox();
      }, 160));
    });
  });
})();
