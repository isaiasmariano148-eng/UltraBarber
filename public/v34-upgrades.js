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
              b.innerHTML = `<span>🎁 <strong>Convite oficial ativo (${esc(ref)})</strong> — Crie sua conta para ganhar 15 dias grátis completos.</span>`;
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
    // v6.0 Exact Reference Luxury System (.ub6-*) — Double-Bevel Obsidian & Gold + 3D Crowns + Live Lightning/Flame FX + Mirrored Sheen + Exact Ref 2 Boosters
    const lockSvg = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
    const crownGoldSvg = `<svg class="ub6-crown-svg" viewBox="0 0 64 46" fill="none" aria-hidden="true"><defs><linearGradient id="cg1" x1="0" y1="0" x2="64" y2="46" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fff7cc"/><stop offset="35%" stop-color="#f5c84c"/><stop offset="72%" stop-color="#c68a1c"/><stop offset="100%" stop-color="#7c4d08"/></linearGradient><linearGradient id="cg1r" x1="32" y1="4" x2="62" y2="38" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde047"/><stop offset="100%" stop-color="#9a6410"/></linearGradient></defs><path d="M6 37L2 11L19 23L32 3L45 23L62 11L58 37H6Z" fill="url(#cg1)" stroke="#fef9c3" stroke-width="1.8" stroke-linejoin="round"/><path d="M32 3L45 23L62 11L58 37H32V3Z" fill="url(#cg1r)" opacity="0.55"/><rect x="7" y="38.5" width="50" height="5.5" rx="2.5" fill="url(#cg1)" stroke="#fef9c3" stroke-width="1.2"/></svg>`;
    const crownGreenSvg = `<svg class="ub6-crown-svg" viewBox="0 0 64 46" fill="none" aria-hidden="true"><defs><linearGradient id="cg2" x1="0" y1="0" x2="64" y2="46" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ecfccb"/><stop offset="40%" stop-color="#a3e635"/><stop offset="100%" stop-color="#15803d"/></linearGradient></defs><path d="M6 37L2 11L19 23L32 3L45 23L62 11L58 37H6Z" fill="url(#cg2)" stroke="#f7fee7" stroke-width="1.8" stroke-linejoin="round"/><rect x="7" y="38.5" width="50" height="5.5" rx="2.5" fill="url(#cg2)" stroke="#f7fee7" stroke-width="1.2"/></svg>`;
    const packIcons = {
      turbo_solo: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.2" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.2" fill="currentColor" stroke="none"/><path d="M3 6h4l2.8 14a2 2 0 0 0 2 1.6h11.4a2 2 0 0 0 1.95-1.55L27 11H8.4"/><path d="M18.5 6.5l-4.2 6h3.8l-2.4 5.5" fill="currentColor" stroke="currentColor" stroke-width="1.6"/></svg>`,
      impulso_loja_unica: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.2" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.2" fill="currentColor" stroke="none"/><path d="M3 7h4l2.8 13.5a2 2 0 0 0 2 1.5h11.4a2 2 0 0 0 1.95-1.55L27 12H8.4"/><path d="M12 12V7h11v5M12 9.5h11" stroke-width="2.1"/></svg>`,
      equipe_canal_pro: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.2" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.2" fill="currentColor" stroke="none"/><path d="M3 7h4l2.8 13.5a2 2 0 0 0 2 1.5h11.4a2 2 0 0 0 1.95-1.55L27 12H8.4"/><circle cx="17.5" cy="7.5" r="2.2" fill="currentColor" stroke="none"/><circle cx="12.5" cy="9" r="1.6" fill="currentColor" stroke="none"/><circle cx="22.5" cy="9" r="1.6" fill="currentColor" stroke="none"/></svg>`,
      filial_ponte: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.1" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.1" fill="currentColor" stroke="none"/><path d="M4 19h24M7 19V9m18 10V9M7 10c4.5 5.5 13.5 5.5 18 0M12 19v-5.5M20 19v-5.5M16 19v-4.5M9 22h14"/></svg>`,
      expansao_master: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.2" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.2" fill="currentColor" stroke="none"/><path d="M3 7h4l2.8 13.5a2 2 0 0 0 2 1.5h11.4a2 2 0 0 0 1.95-1.55L27 12H9"/><path d="M12.5 16.5l4.5-4.5 3 2.5 5.5-6.5m0 0h-4.5m4.5 0v4.5" stroke-width="2.6"/></svg>`,
      escala_rede: `<svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="26" r="2.2" fill="currentColor" stroke="none"/><circle cx="22" cy="26" r="2.2" fill="currentColor" stroke="none"/><path d="M3 7h4l2.8 13.5a2 2 0 0 0 2 1.5h11.4a2 2 0 0 0 1.95-1.55L27 12H8.4"/><circle cx="16" cy="7.5" r="2" fill="currentColor" stroke="none"/><circle cx="23" cy="6" r="2" fill="currentColor" stroke="none"/><circle cx="25.5" cy="11" r="1.6" fill="currentColor" stroke="none"/><path d="M16 7.5l7-1.5M23 6l2.5 5" stroke-width="1.6"/></svg>`
    };

    const tierVisual = {
      free: { cls: 'ub6-tier-free', crown: '', fx: 'none', cta: 'Link de Convite' },
      plus: { cls: 'ub6-tier-plus', crown: '', fx: 'none', cta: 'Assinar Plus' },
      pro: { cls: 'ub6-tier-pro', crown: '', fx: 'none', cta: 'Assinar Pro' },
      master: { cls: 'ub6-tier-master', crown: crownGoldSvg, fx: 'lightning', cta: 'Assinar Master' },
      enterprise: { cls: 'ub6-tier-enterprise', crown: crownGreenSvg, fx: 'emerald-flame', cta: 'Assinar Enterprise' }
    };

    host.innerHTML = `
      <div class="v34-plans-header v35-plans-topbar">
        <div class="v35-plans-head-left">
          <span class="v34-promo-pill v35-promo-shimmer">${esc(promoLabel)}</span>
          <span class="muted" style="font-size:0.78rem;">Clique em qualquer cartão (ou em ⇄) para ver todos os detalhes</span>
        </div>
        <div class="v35-billing-switch" role="group" aria-label="Ciclo de cobrança">
          <button type="button" class="v35-bill-btn is-active" data-billing-mode="monthly">Mensal</button>
          <button type="button" class="v35-bill-btn" data-billing-mode="annual">
            Anual <span class="v35-save-pill">-20%</span>
          </button>
          <span class="v35-bill-slider" aria-hidden="true"></span>
        </div>
      </div>

      <div class="ub6-plans-grid">
        ${plans.map((p) => {
          const vis = tierVisual[p.id] || { cls: 'ub6-tier-plus', crown: '', fx: 'none', cta: 'Assinar' };
          const annualCents = p.price_cents > 0 ? Math.round(p.price_cents * 0.8) : 0;
          const topPerks = (p.features || []).slice(0, 3);
          const extraCount = Math.max(0, (p.features || []).length - 3);
          const isFree = p.id === 'free' || p.price_cents === 0;
          const isCurrent = (currentPlan === p.id) || (currentPlan === 'pro_master' && p.id === 'enterprise');
          return `
          <div class="ub6-card ${vis.cls}" data-ub5-flip="1" data-ub6-fx="${vis.fx}" data-plan-id="${esc(p.id)}" data-monthly-cents="${p.price_cents}" data-annual-cents="${annualCents}" data-orig-cents="${p.original_price_cents || p.price_cents}">
            ${vis.fx === 'lightning' ? `<canvas class="ub6-bolt-canvas" aria-hidden="true"></canvas>` : ''}
            ${vis.fx === 'emerald-flame' ? `<div class="ub6-emerald-flames" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>` : ''}
            ${vis.crown ? `<div class="ub6-crown-holder">${vis.crown}</div>` : ''}

            <!-- FRENTE (MODELO EXATO DA REF 1) -->
            <div class="ub6-inner ub5-front">
              <button type="button" class="ub6-flip-corner" title="Ver todos os detalhes">⇄</button>
              <div class="ub6-brand-eyebrow">UltraBarber</div>
              <div class="ub6-plan-title">${shortTitles[p.id] || esc(p.name)}</div>
              <div class="ub6-price-area">
                ${p.original_price_cents > p.price_cents ? `<div class="ub6-old-price" data-price-old="1">De ${brl(p.original_price_cents)}</div>` : `<div class="ub6-old-price" data-price-old="1">${isCurrent ? 'Plano Ativo' : ''}</div>`}
                <div class="ub6-price-gold" data-price-main="1">${isFree ? 'R$ 0' : brl(p.price_cents)}<span>${isFree ? '' : '/mês'}</span></div>
              </div>
              <div class="ub6-stat-pill">⚡ ${esc(p.badge || (isFree ? '15 dias grátis' : 'Acesso completo'))}</div>
              <div class="ub6-sep"></div>
              <ul class="ub6-perks">
                ${topPerks.map((f) => `<li><span class="ub6-gold-chk">✓</span><span>${esc(f)}</span></li>`).join('')}
              </ul>
              <div class="ub6-cta-wrap">
                ${isFree
                  ? `<button type="button" class="ub6-pill-btn ub6-btn-free v34-buy-btn" data-open-referral="1">🔗 Link de Convite</button>`
                  : `<button type="button" class="ub6-pill-btn ub6-btn-gold-outline v34-buy-btn" data-checkout-plan="${esc(p.id)}" data-checkout-name="${esc(shortTitles[p.id] || p.name)}" data-checkout-cents="${p.price_cents}">${vis.cta}</button>`}
              </div>
            </div>

            <!-- VERSO (DETALHES COMPLETOS) -->
            <div class="ub6-inner ub5-back">
              <div class="ub6-back-top">
                <span class="ub6-back-title">${shortTitles[p.id] || esc(p.name)} — Completo</span>
                <button type="button" class="ub6-flip-corner" style="position:static;" title="Voltar">✕</button>
              </div>
              <div class="ub6-sep"></div>
              <ul class="ub6-perks">
                ${(p.features || []).map((f) => `<li><span class="ub6-gold-chk">✓</span><span>${esc(f)}</span></li>`).join('')}
              </ul>
              ${p.referral_rule ? `<div class="ub5-ref-note" style="margin-top:8px;">🎁 ${esc(p.referral_rule)}</div>` : ''}
              <div class="ub6-cta-wrap">
                ${isFree
                  ? `<button type="button" class="ub6-pill-btn ub6-btn-free v34-buy-btn" data-open-referral="1">🔗 Link de Convite</button>`
                  : `<button type="button" class="ub6-pill-btn ub6-btn-gold-outline v34-buy-btn" data-checkout-plan="${esc(p.id)}" data-checkout-name="${esc(shortTitles[p.id] || p.name)}" data-checkout-cents="${p.price_cents}">${vis.cta}</button>`}
              </div>
            </div>
          </div>`;
        }).join('')}
      </div>

      <!-- 6 PACOTES ADICIONAIS — MODELO EXATO DA REF 2 (BORDA DUPLA METÁLICA + SQUIRCLE 3D + COROA NO EXPANSÃO MASTER) -->
      <div class="ub6-packs-section">
        <div class="ub6-packs-head">
          <div class="ub6-packs-title">TURBINE SEU PLANO — PACOTES ADICIONAIS</div>
          <p class="ub6-packs-sub">Pacotes extras liberados conforme o seu plano atual • Clique no cartão para ver detalhes completos.</p>
        </div>
        <div class="ub6-packs-grid">
          ${boosters.map((b) => {
            const pStyle = ({
              turbo_solo: { cls: 'ub6-pk-teal', crown: false },
              impulso_loja_unica: { cls: 'ub6-pk-blue', crown: false },
              equipe_canal_pro: { cls: 'ub6-pk-gold', crown: false },
              filial_ponte: { cls: 'ub6-pk-blue', crown: false },
              expansao_master: { cls: 'ub6-pk-gold-hero', crown: true },
              escala_rede: { cls: 'ub6-pk-violet', crown: false }
            })[b.id] || { cls: 'ub6-pk-blue', crown: false };
            const normalizedCur = currentPlan === 'pro_master' ? 'enterprise' : currentPlan === 'empresas' ? 'enterprise' : currentPlan;
            const isLocked = normalizedCur !== b.target_plan && currentPlan !== 'pro_master';
            const iconHtml = packIcons[b.id] || packIcons.turbo_solo;
            return `
            <div class="ub6-pack ub62-pack ub63-pack ${pStyle.cls} ${isLocked ? 'is-locked' : ''}" data-ub5-flip="1" data-pack-fx="${esc(b.id)}">
              <canvas class="ub63-pack-fx-canvas" aria-hidden="true"></canvas>
              <span class="ub62-rim-light ub62-rim-top" aria-hidden="true"></span>
              <span class="ub62-rim-light ub62-rim-bot" aria-hidden="true"></span>
              ${pStyle.crown ? `<div class="ub6-pack-crown">${crownGoldSvg}</div>` : ''}
              <!-- FRENTE -->
              <div class="ub6-pack-inner ub5-front">
                <div class="ub6-pack-eyebrow">★ ${esc(b.target_label)}</div>
                <div class="ub6-pack-row">
                  <button type="button" class="ub6-pack-icon-box v34-buy-btn" data-checkout-booster="${esc(b.id)}" data-target-plan="${esc(b.target_plan)}" data-checkout-name="${esc(b.name)}" data-checkout-cents="${b.price_cents}" title="${isLocked ? `Exclusivo para quem possui ${esc(b.target_label)}` : `Adicionar ${esc(b.name)}`}">
                    ${iconHtml}
                    ${isLocked ? `<span class="ub6-mini-lock" title="Requer ${esc(b.target_label)}">${lockSvg}</span>` : ''}
                  </button>
                  <div class="ub6-pack-text">
                    <div class="ub6-pack-name">${esc(b.name)}</div>
                    <div class="ub6-pack-price">+ ${brl(b.price_cents)}<span>/mês</span></div>
                  </div>
                </div>
              </div>
              <!-- VERSO -->
              <div class="ub6-pack-inner ub5-back ub6-pack-back">
                <div class="ub6-pack-back-top">
                  <strong>${esc(b.name)}</strong>
                  <button type="button" class="ub6-flip-corner" style="position:static;" title="Voltar">✕</button>
                </div>
                <div class="ub6-pack-back-sum">${esc(b.summary)}</div>
                <div class="ub6-pack-back-det">${esc(b.details)}</div>
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
    `;

    // Start crisp perimeter golden lightning around Master card (matching Ref 1!)
    startUb6MasterLightning(host);

    // Clean zero-bug front/back toggle
    host.querySelectorAll('[data-ub5-flip]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.v34-buy-btn')) return;
        card.classList.toggle('is-back');
      });
    });

    renderPlanManagement(host);

    // The checkout charges by month only, so the annual price stays hidden until it can really be bought.
    host.querySelector('.v35-billing-switch')?.classList.add('hidden');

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

  // Crisp Golden Perimeter Lightning Bolts around Master Card (matching Ref 1 — gentle 12fps realistic crackle)
  let _ub6BoltTimer = null;
  function startUb6MasterLightning(host) {
    if (_ub6BoltTimer) { clearInterval(_ub6BoltTimer); _ub6BoltTimer = null; }
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const card = host.querySelector('.ub6-card[data-ub6-fx="lightning"]');
    const canvas = card?.querySelector('.ub6-bolt-canvas');
    if (!card || !canvas) return;
    const ctx = canvas.getContext('2d');

    function drawBolt(x1, y1, x2, y2, segs, jitter) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      for (let i = 1; i < segs; i++) {
        const t = i / segs;
        const nx = x1 + (x2 - x1) * t + (Math.random() - 0.5) * jitter;
        const ny = y1 + (y2 - y1) * t + (Math.random() - 0.5) * jitter;
        ctx.lineTo(nx, ny);
      }
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    _ub6BoltTimer = setInterval(() => {
      const rect = card.getBoundingClientRect();
      if (rect.width < 20) return;
      const pad = 16;
      const w = Math.round(rect.width + pad * 2);
      const h = Math.round(rect.height + pad * 2);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.shadowColor = '#facc15';
      ctx.shadowBlur = 12;
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.82)';
      ctx.lineWidth = 1.6;
      // Left & right subtle vertical arcs along the golden border
      drawBolt(pad, pad + 35, pad, h - pad - 35, 9, 13);
      drawBolt(w - pad, pad + 35, w - pad, h - pad - 35, 9, 13);
      if (Math.random() > 0.35) {
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        drawBolt(pad + 20, h - pad, w - pad - 20, h - pad, 7, 10);
      }
      ctx.restore();

      // Animate distinct live FX on the 6 Booster Packs too!
      host.querySelectorAll('.ub63-pack[data-pack-fx]').forEach((pk) => {
        const pCanvas = pk.querySelector('.ub63-pack-fx-canvas');
        if (!pCanvas) return;
        const r = pk.getBoundingClientRect();
        if (r.width < 20) return;
        const pp = 12;
        const pw = Math.round(r.width + pp * 2);
        const ph = Math.round(r.height + pp * 2);
        if (pCanvas.width !== pw || pCanvas.height !== ph) { pCanvas.width = pw; pCanvas.height = ph; }
        const pCtx = pCanvas.getContext('2d');
        pCtx.clearRect(0, 0, pw, ph);
        const id = pk.dataset.packFx;
        pCtx.save();
        if (id === 'expansao_master' || id === 'escala_rede') {
          const isGold = id === 'expansao_master';
          pCtx.shadowColor = isGold ? '#facc15' : '#a855f7';
          pCtx.shadowBlur = 10;
          pCtx.strokeStyle = isGold ? 'rgba(254, 240, 138, 0.85)' : 'rgba(216, 180, 254, 0.82)';
          pCtx.lineWidth = 1.4;
          const drawP = (x1, y1, x2, y2) => {
            pCtx.beginPath(); pCtx.moveTo(x1, y1);
            for (let k = 1; k < 6; k++) {
              const t = k / 6;
              pCtx.lineTo(x1 + (x2 - x1) * t + (Math.random() - 0.5) * 9, y1 + (y2 - y1) * t + (Math.random() - 0.5) * 9);
            }
            pCtx.lineTo(x2, y2); pCtx.stroke();
          };
          drawP(pp + 16, pp, pw - pp - 16, pp);
          if (Math.random() > 0.4) drawP(pp + 16, ph - pp, pw - pp - 16, ph - pp);
        } else {
          // Orbiting luminous energy sparks along the metallic border
          const color = id === 'turbo_solo' ? '#5eead4' : id === 'equipe_canal_pro' ? '#fde047' : '#93c5fd';
          pCtx.shadowColor = color;
          pCtx.shadowBlur = 10;
          pCtx.fillStyle = color;
          for (let s = 0; s < 4; s++) {
            const side = Math.floor(Math.random() * 4);
            const sx = side === 0 || side === 2 ? pp + Math.random() * (pw - pp * 2) : (side === 1 ? pw - pp : pp);
            const sy = side === 1 || side === 3 ? pp + Math.random() * (ph - pp * 2) : (side === 0 ? pp : ph - pp);
            pCtx.beginPath();
            pCtx.arc(sx, sy, 1.4 + Math.random() * 1.6, 0, Math.PI * 2);
            pCtx.fill();
          }
        }
        pCtx.restore();
      });
    }, 125);
  }

  // Dedicated Sleek Dark Luxury In-App Checkout Modal (Tracked Pix TXID + QR Code — ZERO ugly browser alerts!)
  // Paid plan status with a real way to stop the charge, plus the pending list for the app owner.
  async function renderPlanManagement(host) {
    let box = $('planManageBox');
    if (!box) {
      box = document.createElement('div');
      box.id = 'planManageBox';
      host.after(box);
    }
    const [me, own] = await Promise.all([api('/api/auth/me'), api('/api/owner/checkouts')]);
    const lic = (me.ok && me.data.license) || {};
    const paid = lic.plan_paid_until && lic.effective_plan !== 'free' && lic.effective_plan !== 'trial';
    const until = paid ? new Date(lic.plan_paid_until).toLocaleDateString('pt-BR') : '';
    const card = 'margin-top:12px;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,0.12);';
    box.innerHTML = (paid ? `
      <div style="${card}">
        <strong>Plano ${esc(String(lic.effective_plan).toUpperCase())} ${lic.cancel_at_period_end ? `ativo até ${esc(until)}` : 'ativo, renova todo mês'}</strong>
        ${lic.cancel_at_period_end ? '<div class="muted">Sem renovação automática.</div>' : '<div style="margin-top:8px;"><button type="button" id="btnCancelPlan" class="btn btn-sm">Cancelar renovação</button></div>'}
        <div id="planManageMsg" class="muted" role="status" style="margin-top:6px;"></div>
      </div>` : '') + (own.ok && own.data.checkouts ? `
      <div style="${card}">
        <strong>Pagamentos para conferir (${own.data.checkouts.length})</strong>
        ${own.data.checkouts.map((c) => `
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;">
            <span style="flex:1;min-width:200px;">${esc(c.item_name)} · ${brl(c.amount_cents)} · ${esc(c.email)}<br><span class="muted">${esc(c.receipt_note)}</span></span>
            <button type="button" class="btn btn-sm btn-primary" data-owner-checkout="${c.id}/approve">Recebi, liberar</button>
            <button type="button" class="btn btn-sm" data-owner-checkout="${c.id}/reject">Não recebi</button>
          </div>`).join('') || '<div class="muted">Nenhum pagamento esperando.</div>'}
      </div>` : '');
    $('btnCancelPlan')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      const r = await api('/api/plans/cancel', { method: 'POST', body: '{}' });
      const msg = $('planManageMsg');
      msg.textContent = r.data.message || r.data.error || 'Não foi possível agora. Tente de novo.';
      if (r.data.portal_url) {
        const a = document.createElement('a');
        a.href = r.data.portal_url; a.target = '_blank'; a.rel = 'noopener'; a.className = 'btn btn-sm btn-primary'; a.textContent = 'Abrir página do Stripe';
        a.style.cssText = 'display:inline-block;margin-top:8px;text-decoration:none;';
        msg.append(document.createElement('br'), a);
      }
      if (!r.ok) e.target.disabled = false;
    });
    box.querySelectorAll('[data-owner-checkout]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      await api(`/api/owner/checkouts/${b.dataset.ownerCheckout}`, { method: 'POST', body: '{}' });
      renderPlanManagement(host);
    }));
  }

  async function openPlanCheckoutModal(opts) {
    let bd = $('modalPlanPay');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'modalPlanPay'; // app.js owns #modalPlanCheckout; sharing the id wiped its content
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');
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
        const planBtn = document.querySelector(`.v34-buy-btn[data-checkout-plan="${opts.requiredPlanId}"]`);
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

    bd.innerHTML = `<div class="modal-box" style="max-width:460px;text-align:center;"><p class="muted">Preparando o pagamento...</p><button type="button" id="btnClosePlanCheckout" class="btn btn-sm">Fechar</button></div>`;
    $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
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
            <button type="button" id="btnCopyPlanPix" class="btn btn-sm" style="width:100%;">📋 Copiar Código Pix (Copia e Cola)</button>
            <button type="button" id="btnConfirmCheckoutPix" class="btn btn-primary" style="width:100%;">✓ Já efetuei o Pix — Registrar &amp; Rastrear Ativação</button>
          </div>
        </div>

        <div id="payPaneCard" class="hidden" style="text-align:left;padding:10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.1);margin-bottom:8px;">
          <div style="font-weight:800;margin-bottom:6px;">💳 Cartão de crédito — página segura do Stripe</div>
          <p class="muted" style="font-size:0.78rem;margin:0 0 10px;">${d.card_auto ? 'O plano é liberado sozinho assim que o pagamento é aprovado. Deixe esta janela aberta.' : 'Depois de pagar, a liberação é conferida pelo suporte.'} Rastreio: <strong>${esc(d.txid)}</strong>.</p>
          <div style="display:flex;flex-direction:column;gap:8px;">
${d.card_url ? `<a href="${esc(d.card_url)}" id="btnOpenCardCheckout" target="_blank" rel="noopener" class="btn btn-primary" style="text-align:center;text-decoration:none;">💳 Pagar ${brl(d.amount_cents)} com Cartão (Stripe) →</a>` : '<div class="muted" style="font-size:0.8rem;">Este item ainda não tem pagamento por cartão. Use Pix ou PayPal.</div>'}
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
        $('checkoutConfirmStatus').textContent = `Rastreio ${d.txid} (${label}) registrado. O plano é liberado depois que o suporte conferir o pagamento.`;
      } else if ($('checkoutConfirmStatus')) {
        $('checkoutConfirmStatus').style.color = '#fca5a5';
        $('checkoutConfirmStatus').textContent = cr.data?.error || 'Não consegui registrar agora. Confira a internet e toque de novo.';
      }
    };
    $('btnClosePlanCheckout').onclick = () => bd.classList.add('hidden');
    $('btnCopyPlanPix').onclick = () => {
      const copied = navigator.clipboard ? navigator.clipboard.writeText(d.br_code) : Promise.reject(new Error('no clipboard'));
      copied.catch(() => { window.prompt('Copie o código Pix:', d.br_code); return Promise.reject(new Error('manual')); }).then(() => {
        $('checkoutConfirmStatus').style.color = '#6ee7b7';
        $('checkoutConfirmStatus').textContent = '✓ Código Pix copiado! Pague no app do seu banco e clique em confirmar.';
      }).catch(() => {});
    };
    $('btnConfirmCheckoutPix').onclick = () => confirmPayment('Pix enviado', $('btnConfirmCheckoutPix'));
    // After the card page opens, watch until the server confirms the payment.
    $('btnOpenCardCheckout')?.addEventListener('click', () => {
      const status = $('checkoutConfirmStatus');
      if (!d.card_auto) { confirmPayment('Cartão', null); return; }
      status.textContent = 'Aguardando a confirmação do pagamento...';
      let tries = 0;
      const timer = setInterval(async () => {
        if (++tries > 180 || !document.body.contains(status) || bd.classList.contains('hidden')) return clearInterval(timer);
        const c = await api(`/api/plans/checkout/${d.checkout_id}`);
        if (c.ok && c.data.status === 'pago') {
          clearInterval(timer);
          status.style.color = '#6ee7b7';
          status.textContent = '✓ Pagamento aprovado! Plano liberado.';
          setTimeout(() => window.location.reload(), 1500);
        }
      }, 5000);
    });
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

    host.classList.add('top-clients-podium');
    const bMedals = [
      { cls: 'is-first', label: '🚀 1º LUGAR', stars: '★★★★★', tag: 'Destaque Ouro', defaultImg: '/podium-crown-1st.jpg' },
      { cls: 'is-second', label: '🚀 2º LUGAR', stars: '★★★★☆', tag: 'Elite Esmeralda', defaultImg: '/podium-trophy-2nd.jpg' },
      { cls: 'is-third', label: '🚀 3º LUGAR', stars: '★★★☆☆', tag: 'Destaque Bronze', defaultImg: '/podium-trophy-3rd.jpg' }
    ];
    host.innerHTML = `
      <canvas class="tcp-fireworks-canvas" id="tcpBarbersConfettiCanvas" aria-hidden="true"></canvas>
      <div class="tcp-head">
        <div class="tcp-title">🔥 TOP 3 BARBEIROS</div>
        <div class="tcp-controls">
          <button type="button" class="btn btn-sm ${period === 'month' ? 'btn-primary' : ''}" data-bp="month">Do Mês</button>
          <button type="button" class="btn btn-sm ${period === 'year' ? 'btn-primary' : ''}" data-bp="year">Do Ano</button>
          <button type="button" class="btn btn-sm ${metric === 'cuts' ? 'btn-primary' : ''}" data-bm="cuts">Atendimentos</button>
          <button type="button" class="btn btn-sm ${metric === 'revenue' ? 'btn-primary' : ''}" data-bm="revenue">Faturamento</button>
        </div>
      </div>
      <div class="tcp-grid">
        ${[0, 1, 2].map((i) => {
          const b = list[i];
          const m = bMedals[i];
          const bName = b ? b.name : `${i + 1}º Lugar Disponível`;
          const bSub = b ? (b.specialty || 'Barbeiro Profissional') : 'Aguardando atendimentos';
          const bStat = b
            ? (metric === 'cuts' ? `✂ ${b.period_cuts || 0} atendimentos` : `💰 ${brl(b.period_revenue_cents || 0)}`)
            : '✂ 0 atendimentos';
          const avSrc = (b && b.avatar_url) || m.defaultImg;
          return `<div class="tcp-card ${m.cls}">
            <div class="tcp-card-body">
              <div class="tcp-badge">${m.label}</div>
              <img src="${avSrc}" class="tcp-avatar tcp-avatar-emblem" alt="">
              <div class="tcp-name">${esc(bName)}</div>
              <div class="tcp-cut">✂ ${esc(bSub)}</div>
              <div class="tcp-stars" aria-label="Avaliação">${m.stars}</div>
              <div class="tcp-insignias">
                <span class="tcp-insig-pill">${m.tag}</span>
              </div>
              <div class="tcp-stat">${bStat}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
    `;
    // Live confetti + celebration sparks animation on Top 3 Barbeiros
    const bCv = document.getElementById('tcpBarbersConfettiCanvas');
    if (bCv && !bCv.dataset.anim) {
      bCv.dataset.anim = '1';
      const ctx = bCv.getContext('2d');
      const colors = ['#fde047', '#2dd4bf', '#34d399', '#fb923c', '#38bdf8', '#f472b6'];
      const parts = Array.from({ length: 28 }, () => ({
        x: Math.random() * 420,
        y: 260 + Math.random() * 140,
        vx: (Math.random() - 0.5) * 0.9,
        vy: -(0.7 + Math.random() * 1.4),
        w: 4 + Math.random() * 4,
        h: 3 + Math.random() * 3,
        rot: Math.random() * 6.28,
        vrot: (Math.random() - 0.5) * 0.12,
        c: colors[Math.floor(Math.random() * colors.length)]
      }));
      const step = () => {
        if (!document.body.contains(bCv)) return;
        const W = bCv.clientWidth || 420;
        const H = bCv.clientHeight || 420;
        if (bCv.width !== W || bCv.height !== H) { bCv.width = W; bCv.height = H; }
        ctx.clearRect(0, 0, W, H);
        for (const p of parts) {
          p.x += p.vx; p.y += p.vy; p.rot += p.vrot;
          if (p.y < -12) { p.y = H + 10; p.x = Math.random() * W; }
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.globalAlpha = 0.72;
          ctx.fillStyle = p.c;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    host.querySelectorAll('[data-bp]').forEach((b) => { b.onclick = () => { host.dataset.period = b.dataset.bp; renderTop3BarbersPodium(); }; });
    host.querySelectorAll('[data-bm]').forEach((b) => { b.onclick = () => { host.dataset.metric = b.dataset.bm; renderTop3BarbersPodium(); }; });
    host.querySelectorAll('[data-podium-print]').forEach((b) => { b.addEventListener('click', () => window.print()); });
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
            <img src="${b.icon}" alt="" />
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
        <div style="display:flex;gap:6px;align-items:center;">
          <button type="button" class="btn btn-sm" data-quick-wa-cli="${c.id}" title="Enviar mensagem no WhatsApp (Aniversário, Cobrança c/ Pix ou Outros)" style="border-color:rgba(16,185,129,0.45);color:#6ee7b7;">💬</button>
          <button type="button" class="btn btn-sm">Abrir Ficha →</button>
        </div>
      </div>
    `).join('');
    listEl.querySelectorAll('[data-quick-wa-cli]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = Number(btn.getAttribute('data-quick-wa-cli'));
        const cliObj = clients.find((x) => Number(x.id) === cid);
        if (cliObj && typeof window.openClientMsgModalV74 === 'function') {
          window.openClientMsgModalV74(cliObj);
        }
      });
    });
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
      <a class="v34-sec-pill" href="https://ultrabarber-oficial.vercel.app" target="_blank" rel="noopener" title="Conexão criptografada HTTPS / TLS 1.3">🔒 Site Blindado HTTPS ↗</a>
      <a class="v34-sec-pill" href="/privacidade.html" target="_blank" rel="noopener">🛡 Conformidade LGPD ↗</a>
      <a class="v34-sec-pill" href="/termos.html" target="_blank" rel="noopener">📜 Termos &amp; Segurança ↗</a>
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

    const runV34Authenticated = () => {
      const appEl = document.getElementById('appView');
      if (!appEl || appEl.classList.contains('hidden')) return;
      renderUpgradedPlansAndBoosters();
      renderTop3BarbersPodium();
      loadClientSearchBox();
    };
    setTimeout(runV34Authenticated, 850);
    window.addEventListener('ub:authenticated', () => setTimeout(runV34Authenticated, 250));

    document.querySelectorAll('[data-tab="config"], [data-tab="clientes"], [data-tab="comanda"]').forEach((t) => {
      t.addEventListener('click', () => setTimeout(runV34Authenticated, 160));
    });
  });
})();
