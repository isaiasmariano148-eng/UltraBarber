(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = $('root');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const api = async (url, body, method) => {
    try {
      const r = await fetch(url, { method: method || (body ? 'POST' : 'GET'), credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, data: r.ok ? data : { error: 'Algo deu errado. Tente de novo.', ...data } };
    } catch { return { ok: false, status: 0, data: { error: 'Sem internet. Confira a conexão e tente de novo.' } }; }
  };
  const state = { me: null, bookings: [], past: [], favorites: [], found: null, point: null, near: '', busy: false };
  const fail = (id, text) => { const e = $(id); e.textContent = text || ''; e.classList.toggle('hidden', !text); };
  // A button never fires twice while the answer is on its way.
  const once = (btn, fn) => async (ev) => { ev?.preventDefault(); if (btn.disabled) return; btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };

  // ---------- Entrar / criar conta ----------
  function auth(mode = 'login', pre = {}) {
    $('btnMe').classList.add('hidden');
    const head = mode === 'login' || mode === 'register' ? `
      <p style="margin-bottom:12px;">Ache uma barbearia perto de você e marque seu horário.</p>
      <div class="tabs"><button type="button" class="btn2 ${mode === 'login' ? 'main' : ''}" id="tLogin">Entrar</button><button type="button" class="btn2 ${mode === 'register' ? 'main' : ''}" id="tReg">Criar conta</button></div>
      <a class="btn2 wide" style="margin:0 0 12px;" href="/api/auth/google/start?client_return=%2Fbuscar">Continuar com Google</a>` : '';
    const field = (id, label, type, more = '') => `<div class="field-group"><label class="field-label" for="${id}">${label}</label><input id="${id}" type="${type}" class="field-input" ${more}></div>`;
    const forms = {
      login: `${field('fEmail', 'E-mail', 'email', 'required autocomplete="username"')}${field('fPwd', 'Senha', 'password', 'required autocomplete="current-password"')}
        <button class="btn2 main wide">Entrar</button><button type="button" id="tRec" class="link-btn" style="margin-top:12px;">Esqueci minha senha</button>`,
      register: `${field('fName', 'Seu nome', 'text', 'required maxlength="80" autocomplete="name"')}${field('fEmail', 'E-mail', 'email', 'required autocomplete="email"')}${field('fPhone', 'WhatsApp com DDD', 'tel', 'autocomplete="tel" placeholder="(32) 99999-0000"')}${field('fPwd', 'Crie uma senha (mínimo 6)', 'password', 'required minlength="6" autocomplete="new-password"')}
        <button class="btn2 main wide">Criar conta</button>`,
      code: `<h2>Verifique seu e-mail</h2><p style="margin-bottom:12px;">Enviamos um código para <strong>${esc(pre.email)}</strong>. Olhe também a pasta de Spam.</p>
        ${field('fCode', 'Código', 'text', 'required inputmode="numeric" maxlength="6" autocomplete="one-time-code"')}
        <button class="btn2 main wide">Confirmar</button><button type="button" id="tAgain" class="btn2 wide">Não chegou? Reenviar código</button><button type="button" id="tBack" class="link-btn" style="margin-top:12px;">Voltar</button>`,
      recover: `<h2>Criar senha nova</h2>${field('fEmail', 'E-mail da sua conta', 'email', 'required autocomplete="username"')}
        <div id="recNext" class="hidden">${field('fCode', 'Código que chegou no e-mail', 'text', 'inputmode="numeric" maxlength="8" autocomplete="one-time-code"')}${field('fPwd', 'Senha nova (mínimo 6)', 'password', 'autocomplete="new-password"')}</div>
        <button class="btn2 main wide" id="recGo">Enviar código</button><button type="button" id="tBack" class="link-btn" style="margin-top:12px;">Voltar</button>`
    };
    root.innerHTML = `${head}<form id="aForm"><div id="aErr" class="err hidden" role="alert"></div>${forms[mode]}</form>`;
    if ($('fEmail') && pre.email) $('fEmail').value = pre.email;
    $('tLogin') && ($('tLogin').onclick = () => auth('login'));
    $('tReg') && ($('tReg').onclick = () => auth('register'));
    $('tRec') && ($('tRec').onclick = () => auth('recover', { email: $('fEmail').value }));
    $('tBack') && ($('tBack').onclick = () => auth('login', pre));
    const btn = $('aForm').querySelector('button.main');
    const post = async (url, body) => { fail('aErr', ''); const r = await api(url, body); if (!r.ok && !r.data.needs_code) fail('aErr', r.data.error); return r; };
    const val = (id) => $(id)?.value.trim() || '';
    let sent = false;
    $('aForm').onsubmit = once(btn, async () => {
      if (mode === 'login') {
        const r = await post('/api/public/client/login', { email: val('fEmail'), password: $('fPwd').value });
        if (r.data.needs_code) return auth('code', { email: r.data.email, password: $('fPwd').value });
        if (r.ok) await start();
      } else if (mode === 'register') {
        const data = { name: val('fName'), email: val('fEmail'), phone: val('fPhone'), password: $('fPwd').value };
        const r = await post('/api/public/client/register', data);
        if (r.data.needs_code) return auth('code', data);
        if (r.ok) await start();
      } else if (mode === 'code') {
        const r = await post('/api/public/client/verify', { email: pre.email, code: val('fCode'), password: pre.password });
        if (r.ok) await start();
      } else if (!sent) {
        const r = await post('/api/public/client/recover/request', { email: val('fEmail') });
        if (r.ok) { sent = true; $('recNext').classList.remove('hidden'); $('recGo').textContent = 'Salvar senha nova'; $('fCode').focus(); }
      } else {
        const r = await post('/api/public/client/recover/confirm', { email: val('fEmail'), code: val('fCode'), new_password: $('fPwd').value });
        if (r.ok) { const l = await api('/api/public/client/login', { email: val('fEmail'), password: $('fPwd').value }); if (l.ok) await start(); else auth('login', { email: val('fEmail') }); }
      }
    });
    if ($('tAgain')) $('tAgain').onclick = once($('tAgain'), async () => {
      if (!pre.name) return auth('register', { email: pre.email });
      const r = await post('/api/public/client/register', pre);
      if (r.ok) fail('aErr', r.data.wait_seconds < 60 ? `Já enviamos. Aguarde ${r.data.wait_seconds} segundos para pedir de novo.` : 'Código enviado de novo. Use o mais recente.');
    });
  }

  // ---------- Meus agendamentos ----------
  const dayOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysTo = (d) => Math.round((dayOf(d) - dayOf(new Date())) / 86400000);
  const hour = (d) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  function notice(b) {
    const at = new Date(b.scheduled_at);
    const min = Math.round((at - Date.now()) / 60000);
    const shop = esc(b.shop_name);
    if (min < -60) return '';
    if (min <= 0) return `<div class="notice now">Seu horário na ${shop} era às ${hour(at)}. Se atrasou, avise a barbearia.</div>`;
    if (min <= 30) return `<div class="notice now">Faltam ${min} minutos para o seu horário na ${shop}, às ${hour(at)}. Hora de ir!</div>`;
    if (min <= 60) return `<div class="notice now">Falta menos de 1 hora para o seu horário na ${shop}, às ${hour(at)}.</div>`;
    if (daysTo(at) === 0) return `<div class="notice">É hoje! Você tem horário na ${shop} às ${hour(at)}.</div>`;
    if (daysTo(at) === 1) return `<div class="notice">Amanhã você tem horário na ${shop} às ${hour(at)}.</div>`;
    return '';
  }
  // Calendar file: the phone itself rings one day and one hour before, even with the app closed.
  function calendar(b) {
    const p = (n) => String(n).padStart(2, '0');
    const stamp = (d) => `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}00`;
    const txt = (v) => String(v || '').replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, ' ');
    const at = new Date(b.scheduled_at);
    const alarm = (t, d) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${txt(d)}`, `TRIGGER:${t}`, 'END:VALARM'];
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//UltraBarber//Busca//PT', 'BEGIN:VEVENT', `UID:ub-${b.id}@ultrabarber`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(new Date(+at + (b.duration_min || 30) * 60000))}`,
      `SUMMARY:${txt(`${b.service_name} na ${b.shop_name}`)}`, `LOCATION:${txt(b.address)}`, ...alarm('-P1D', `Amanhã: ${b.shop_name}`), ...alarm('-PT1H', `Falta 1 hora: ${b.shop_name}`), 'END:VEVENT', 'END:VCALENDAR'];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
    a.download = 'agendamento.ics'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function paintBookings() {
    const box = $('mine'); if (!box) return;
    const LOC = window.UBLang?.locale || 'pt-BR'; const live = state.bookings.filter((b) => new Date(b.scheduled_at) > Date.now() - 3600000);
    box.innerHTML = `${live.map(notice).join('')}<h2>Meus agendamentos</h2>${live.length ? live.map((b) => {
      const at = new Date(b.scheduled_at);
      return `<div class="card ours"><strong>${esc(b.shop_name)}</strong><p>${esc(at.toLocaleDateString(LOC, { weekday: 'long', day: '2-digit', month: 'long' }))}, às ${hour(at)}<br>${esc(b.service_name)} com ${esc(b.barber_name)}${b.address ? `<br>${esc(b.address)}` : ''}</p>
        <div class="row" style="margin-top:10px;"><button type="button" class="btn2" data-cal="${Number(b.id)}">Lembrar no celular</button><a class="btn2" href="/agendar/${encodeURIComponent(b.public_slug)}">Ver ou mudar</a>${b.address ? `<a class="btn2" target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(b.address)}">Como chegar</a>` : ''}</div></div>`;
    }).join('') : '<p class="card">Nenhum horário marcado. Procure uma barbearia abaixo.</p>'}
    ${state.favorites.length ? `<h2>Minhas favoritas</h2>${state.favorites.map((f) => `<div class="card row" style="justify-content:space-between;"><strong data-raw>${esc(f.name)}</strong><a class="btn2 main" href="/agendar/${encodeURIComponent(f.slug)}">Marcar horário</a></div>`).join('')}` : ''}
    ${state.past.length ? `<details class="card"><summary style="cursor:pointer;font-weight:700;">Já fui</summary>${state.past.map((b) => `<div style="padding:10px 0;border-top:1px solid var(--border);margin-top:10px;"><strong data-raw>${esc(b.shop_name)}</strong><p>${esc(new Date(b.scheduled_at).toLocaleDateString(LOC))} · ${esc(b.service_name)}</p><div class="row" style="margin-top:8px;"><a class="btn2" href="/agendar/${encodeURIComponent(b.public_slug)}">Marcar de novo</a>${b.client_rating ? `<span>${'★'.repeat(b.client_rating)}</span>` : `<span class="row" style="gap:2px;" role="group" aria-label="Dar nota">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="btn2" style="padding:8px;min-width:40px;" data-rate="${Number(b.id)}" data-n="${n}" aria-label="${n}">☆</button>`).join('')}</span>`}</div></div>`).join('')}</details>` : ''}`;
    box.querySelectorAll('[data-rate]').forEach((x) => { x.onclick = once(x, async () => { const a = await api('/api/public/appointment/rate', { appointment_id: Number(x.dataset.rate), rating: Number(x.dataset.n) }); if (a.ok) await loadBookings(); else x.closest('details').insertAdjacentHTML('beforeend', `<p class="err">${esc(a.data.error)}</p>`); }); });
    box.querySelectorAll('[data-cal]').forEach((x) => { x.onclick = () => calendar(live.find((b) => b.id === Number(x.dataset.cal))); });
  }

  // ---------- Procurar ----------
  function message() {
    const h = new Date().getHours();
    const hi = h >= 5 && h < 12 ? 'Bom dia' : h >= 12 && h < 18 ? 'Boa tarde' : 'Boa noite';
    return `${hi}! Gostaria de saber sobre a disponibilidade de horário para marcação.\n\n` +
      `* Atenção, essa é uma mensagem real de um cliente, você precisa responder. Responda a ele com os horários disponíveis. O cliente achou sua barbearia pelo aplicativo UltraBarber Cliente. Se quiser receber agendamentos direto na sua agenda, você pode usar o nosso aplicativo com teste grátis: ${location.origin}`;
  }
  const km = (v) => (v === null || v === undefined ? '' : `${String(v).replace('.', ',')} km`);
  function paintFound() {
    const box = $('found'); const f = state.found; if (!box || !f) return;
    const gmaps = f.located ? `https://www.google.com/maps/search/barbearia/@${f.lat},${f.lng},15z` : 'https://www.google.com/maps/search/barbearia+perto+de+mim';
    box.innerHTML = `
      <h2>Marque direto aqui</h2>
      ${f.shops.map((s) => `<div class="card ours"><span class="tag">Faz parte do UltraBarber</span><div class="row" style="flex-wrap:nowrap;">${s.logo ? `<img class="ph" alt="" src="${esc(s.logo)}">` : ''}<div><strong>${esc(s.name)}</strong><p>${esc(s.address)}<br>${[km(s.km), s.hours, s.reviews ? `nota ${s.rating.toFixed(1).replace('.', ',')} (${s.reviews})` : ''].filter(Boolean).map(esc).join(' · ')}</p></div></div><div class="row" style="margin-top:8px;flex-wrap:nowrap;"><a class="btn2 main" style="flex:1;" href="/agendar/${encodeURIComponent(s.slug)}">Marcar horário</a><button type="button" class="btn2" data-fav="${Number(s.uid)}" aria-pressed="${Boolean(s.favorite)}" aria-label="Favorita">${s.favorite ? '♥' : '♡'}</button></div></div>`).join('') || '<p class="card">Ainda não há barbearia do UltraBarber nessa busca.</p>'}
      <h2>Outras barbearias da região</h2>
      ${f.others.length ? `<p class="warn"><strong>Atenção:</strong> estas barbearias não fazem parte do UltraBarber. Os dados vêm de um mapa público (OpenStreetMap) ou de outras pessoas e podem estar errados. Confirme o número, não pague antes, não clique em links que receber e prefira pagar no local. Conferir é responsabilidade sua.</p>` : ''}
      ${f.others.map((o, i) => `<div class="card">${o.added ? `<span class="tag" ${o.confirmed ? '' : 'style="background:rgba(245,158,11,.15);color:#fde68a;"'}>${o.confirmed ? 'Confirmada pela barbearia' : 'Adicionada por cliente, ainda não confirmada'}</span><br>` : ''}${o.photo ? `<img alt="" src="${esc(o.photo)}" style="width:100%;max-height:180px;object-fit:cover;border-radius:10px;margin-bottom:8px;">` : ''}<strong data-raw>${esc(o.name)}</strong><p>${[o.address, km(o.km)].filter(Boolean).map(esc).join(' · ')}<br>${o.phone ? `Telefone: ${esc(o.phone)} (confirme antes)` : 'Telefone não informado no mapa'}</p>${o.whatsapp ? `<button type="button" class="btn2 wide" data-wa="${i}">Enviar mensagem via WhatsApp</button>` : ''}${o.token && o.whatsapp ? `<button type="button" class="btn2 wide" data-ask="${i}">Pedir para a barbearia confirmar</button>` : ''}${o.added ? `<button type="button" class="link-btn" style="margin-top:10px;" data-report="${Number(o.id)}">Avisar que está errada</button>` : ''}</div>`).join('')
        || `<p class="card">${!f.located ? 'Use sua localização ou escreva sua cidade para ver outras barbearias.' : f.map_ok ? 'O mapa público não mostrou outras por aqui.' : 'O mapa público não respondeu agora. Tente de novo em instantes.'}</p>`}
      <a class="btn2 wide" target="_blank" rel="noopener noreferrer" href="${esc(gmaps)}">Ver mais no Google Maps</a>
      <div class="card" style="margin-top:12px;"><strong>Não achou a sua barbearia?</strong><p>Adicione nome, endereço, telefone e foto. Leva um minuto.</p><button type="button" id="btnAdd" class="btn2 main wide">Adicionar barbearia</button></div>
      <p style="font-size:12px;color:var(--muted);margin-top:10px;">Dados do mapa: © colaboradores do OpenStreetMap. Para buscar, enviamos só a sua região aproximada, sem o seu nome.</p>`;
    box.querySelectorAll('[data-wa]').forEach((b) => { b.onclick = () => { window.open(`https://wa.me/${f.others[Number(b.dataset.wa)].whatsapp}?text=${encodeURIComponent(message())}`, '_blank', 'noopener'); }; });
    box.querySelectorAll('[data-ask]').forEach((b) => { b.onclick = () => askConfirm(f.others[Number(b.dataset.ask)]); });
    box.querySelectorAll('[data-fav]').forEach((b) => { b.onclick = once(b, async () => { const s = f.shops.find((x) => x.uid === Number(b.dataset.fav)); const a = await api('/api/public/client/favorite', { uid: s.uid, on: !s.favorite }); if (!a.ok) return fail('sErr', a.data.error); s.favorite = !s.favorite; b.textContent = s.favorite ? '♥' : '♡'; b.setAttribute('aria-pressed', s.favorite); await loadBookings(); }); });
    box.querySelectorAll('[data-report]').forEach((b) => { b.onclick = once(b, async () => { const a = await api('/api/public/places/report', { id: Number(b.dataset.report) }); b.textContent = a.ok ? 'Obrigado pelo aviso.' : a.data.error; if (a.ok) b.onclick = null; }); });
    $('btnAdd').onclick = addPlace;
  }

  // ---------- Adicionar barbearia ----------
  const askConfirm = (p) => window.open(`https://wa.me/${p.whatsapp}?text=${encodeURIComponent(`Olá! Adicionei a ${p.name} no aplicativo UltraBarber Cliente, para mais clientes acharem vocês. Para confirmar que os dados estão certos, a barbearia abre este link e digita o código que chega no e-mail dela:\n${location.origin}/buscar?confirmar=${p.token}`)}`, '_blank', 'noopener');
  function addPlace() {
    let photo = ''; let spot = null;
    root.innerHTML = `<form id="nForm"><h2>Adicionar barbearia</h2><div id="nErr" class="err hidden" role="alert"></div>
      <div class="field-group"><label class="field-label" for="nName">Nome da barbearia</label><input id="nName" class="field-input" required minlength="3" maxlength="80"></div>
      <div class="field-group"><label class="field-label" for="nPhone">Telefone ou WhatsApp com DDD</label><input id="nPhone" type="tel" class="field-input" required maxlength="20"></div>
      <div class="field-group"><label class="field-label" for="nAddr">Endereço: rua, número e cidade</label><input id="nAddr" class="field-input" required minlength="8" maxlength="160"></div>
      <div class="row"><button type="button" id="nHere" class="btn2">Estou aqui agora</button><label class="btn2">Colocar foto<input id="nFile" type="file" accept="image/*" style="position:absolute;opacity:0;width:1px;height:1px;"></label></div>
      <p id="nMsg" role="status" style="font-size:13px;margin-top:8px;"></p><img id="nPic" class="hidden" alt="Foto escolhida" style="width:100%;max-height:180px;object-fit:cover;border-radius:10px;margin-top:8px;">
      <label style="display:flex;gap:10px;align-items:center;margin:14px 0;"><input id="nOwner" type="checkbox" style="width:20px;height:20px;"> <span>Sou o responsável por esta barbearia</span></label>
      <p class="warn">Coloque só dados públicos da barbearia e uma foto da fachada, sem rosto de pessoas. A foto aparece para os outros depois que a barbearia confirmar.</p>
      <button class="btn2 main wide">Adicionar</button><button type="button" id="nBack" class="btn2 wide">Voltar</button></form>`;
    $('nBack').onclick = home;
    $('nHere').onclick = once($('nHere'), async () => {
      if (!(await locate(true))) { $('nMsg').textContent = 'Não conseguimos ver sua localização. Escreva o endereço completo.'; return; }
      spot = state.point; $('nMsg').textContent = 'Ponto marcado no mapa.';
    });
    $('nFile').onchange = async () => { try { photo = await shrink($('nFile').files[0], 640); $('nPic').src = photo; $('nPic').classList.remove('hidden'); } catch { fail('nErr', 'Não conseguimos abrir essa foto. Escolha outra.'); } };
    $('nForm').onsubmit = once($('nForm').querySelector('.main'), async () => {
      const p = { name: $('nName').value.trim(), phone: $('nPhone').value.trim(), address: $('nAddr').value.trim(), photo, ...(spot || {}) };
      const owner = $('nOwner').checked;
      const a = await api('/api/public/places', p);
      if (!a.ok) return fail('nErr', a.data.error);
      state.found = null;
      if (owner) return claim(a.data.token, state.me?.email);
      root.innerHTML = `<h2>Barbearia adicionada!</h2><p class="card">Ela já aparece na busca como "ainda não confirmada".${a.data.whatsapp ? ' Agora peça para a barbearia confirmar.' : ''}</p>${a.data.whatsapp ? '<button type="button" id="nAsk" class="btn2 main wide">Pedir confirmação no WhatsApp</button>' : ''}<button type="button" id="nBack" class="btn2 wide">Voltar</button>`;
      $('nBack').onclick = home; if ($('nAsk')) $('nAsk').onclick = () => askConfirm({ ...p, whatsapp: a.data.whatsapp, token: a.data.token });
    });
  }
  // The shop confirms its own place: link received on WhatsApp plus a code sent to its e-mail.
  async function claim(token, mail = '') {
    const g = await api(`/api/public/places/claim?token=${encodeURIComponent(token)}`);
    const leave = () => { if (state.me) home(); else start(); };
    const end = (title, text, more = '') => { root.innerHTML = `<h2>${title}</h2><p class="card">${esc(text)}</p>${more}<button type="button" id="cBack" class="btn2 wide">Ir para a busca</button>`; $('cBack').onclick = leave; };
    const offer = '<a class="btn2 main wide" href="/?criar=1">Receber agendamentos: testar o UltraBarber grátis</a>';
    if (!g.ok) return end('Confirmar barbearia', g.data.error);
    if (g.data.confirmed) return end('Barbearia confirmada', 'Esta barbearia já foi confirmada.', offer);
    root.innerHTML = `<form id="cForm"><h2>Confirmar barbearia</h2><div id="cErr" class="err hidden" role="alert"></div>
      <div class="field-group"><label class="field-label" for="cName">Nome da barbearia</label><input id="cName" class="field-input" required maxlength="80"></div>
      <div class="field-group"><label class="field-label" for="cAddr">Endereço: rua, número e cidade</label><input id="cAddr" class="field-input" required maxlength="160"></div>
      <p style="margin-bottom:12px;">Telefone: <strong data-raw>${esc(g.data.phone)}</strong></p>
      <div class="field-group"><label class="field-label" for="cMail">E-mail da barbearia</label><input id="cMail" type="email" class="field-input" required autocomplete="email"></div>
      <div id="cStep" class="field-group hidden"><label class="field-label" for="cCode">Código que chegou no e-mail</label><input id="cCode" class="field-input" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></div>
      <button class="btn2 main wide" id="cGo">Enviar código</button><button type="button" id="cAgain" class="btn2 wide hidden">Não chegou? Reenviar código</button></form>`;
    $('cName').value = g.data.name; $('cAddr').value = g.data.address; $('cMail').value = mail || '';
    const send = async () => { const a = await api('/api/public/places/claim', { token, email: $('cMail').value.trim() }); fail('cErr', a.ok ? '' : a.data.error); if (a.ok) { $('cStep').classList.remove('hidden'); $('cAgain').classList.remove('hidden'); $('cGo').textContent = 'Confirmar'; $('cCode').focus(); } };
    $('cAgain').onclick = once($('cAgain'), send);
    $('cForm').onsubmit = once($('cGo'), async () => {
      if ($('cStep').classList.contains('hidden')) return send();
      const a = await api('/api/public/places/claim', { token, code: $('cCode').value.trim() || '0', name: $('cName').value.trim(), address: $('cAddr').value.trim() });
      if (!a.ok) return fail('cErr', a.data.error);
      end('Barbearia confirmada', 'Pronto! Agora os clientes veem o selo de confirmada.', offer);
    });
  }
  async function search() {
    const q = new URLSearchParams();
    if ($('sName').value.trim()) q.set('q', $('sName').value.trim());
    const place = $('sPlace').value.trim();
    if (place) q.set('place', place); else if (state.point) { q.set('lat', state.point.lat); q.set('lng', state.point.lng); }
    fail('sErr', ''); $('found').innerHTML = '<p class="card">Procurando…</p>';
    const turn = (state.turn = (state.turn || 0) + 1);
    const r = await api(`/api/public/finder?${q}`);
    if (!state.me || turn !== state.turn) return; // signed out or searched again meanwhile
    if (r.ok) state.found = r.data;
    if (!$('found')) return; // another screen is open now
    if (!r.ok) { $('found').innerHTML = ''; fail('sErr', r.data.error); if (r.status === 401) auth(); return; }
    paintFound();
  }
  const locate = (fine = false) => new Promise((done) => {
    if (!navigator.geolocation) return done(false);
    // About 100 m is enough to look for barbershops; the exact spot stays in the phone.
    navigator.geolocation.getCurrentPosition((p) => { state.point = { lat: p.coords.latitude.toFixed(fine ? 5 : 3), lng: p.coords.longitude.toFixed(fine ? 5 : 3) }; done(true); }, () => done(false), { timeout: 10000, maximumAge: 300000 });
  });

  function home() {
    $('btnMe').classList.remove('hidden');
    root.innerHTML = `<div class="row">${photo(state.me)}<strong><span>Olá,</span> <span data-raw>${esc(state.me.name)}</span>!</strong></div>
      <section id="mine"></section>
      <section><h2>Procurar barbearias</h2><div id="sErr" class="err hidden" role="alert"></div>
        <button type="button" id="sNear" class="btn2 main wide" style="margin-top:0;">Procurar perto de mim</button>
        <form id="sForm" style="margin-top:10px;"><input id="sPlace" class="field-input" maxlength="100" aria-label="Cidade ou bairro" placeholder="Cidade ou bairro. Ex.: Juiz de Fora, MG"><div class="row" style="margin-top:8px;"><input id="sName" class="field-input" maxlength="60" aria-label="Nome da barbearia" placeholder="Nome da barbearia"><button class="btn2">Buscar</button></div></form></section>
      <section id="found"></section>`;
    paintBookings();
    $('sNear').onclick = once($('sNear'), async () => {
      $('sPlace').value = ''; fail('sErr', '');
      if (!(await locate())) { fail('sErr', 'Não conseguimos ver sua localização. Permita no celular ou escreva sua cidade.'); return; }
      await search();
    });
    const go = $('sForm').querySelector('button');
    $('sForm').onsubmit = once(go, search);
    // Automatic only when the person already allowed the position; otherwise the button asks first.
    const auto = navigator.permissions?.query ? navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state === 'granted').catch(() => false) : Promise.resolve(false);
    auto.then(async (ok) => { if (ok) await locate(); if ($('found') && !state.found) await search(); });
    if (state.found) paintFound();
  }

  // ---------- Meus dados ----------
  const photo = (m) => (m.avatar ? `<img class="ph" alt="Sua foto" src="${esc(m.avatar)}">` : `<span class="ph" aria-hidden="true">${esc(String(m.name || '?')[0].toUpperCase())}</span>`);
  const shrink = (file, size = 128) => new Promise((done, no) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); if (size === 128) { c.width = c.height = 128; const s = Math.min(img.width, img.height); c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128); } else { const k = Math.min(1, size / Math.max(img.width, img.height)); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); } URL.revokeObjectURL(img.src); let q = 0.75; let out = c.toDataURL('image/jpeg', q); while (size > 128 && out.length > 88000 && q > 0.25) { q -= 0.1; out = c.toDataURL('image/jpeg', q); } done(out); };
    img.onerror = no; img.src = URL.createObjectURL(file);
  });
  function profile() {
    let avatar = state.me.avatar || '';
    root.innerHTML = `<h2>Meus dados</h2><form id="pForm"><div id="pErr" class="err hidden" role="alert"></div>
      <div class="row" style="margin-bottom:12px;"><span id="pPh">${photo(state.me)}</span><label class="btn2">Escolher foto<input id="pFile" type="file" accept="image/*" style="position:absolute;opacity:0;width:1px;height:1px;"></label></div>
      <div class="field-group"><label class="field-label" for="pName">Nome</label><input id="pName" class="field-input" required maxlength="80"></div>
      <div class="field-group"><label class="field-label" for="pPhone">WhatsApp com DDD</label><input id="pPhone" type="tel" class="field-input" maxlength="20"></div>
      <p style="font-size:14px;color:var(--muted);">E-mail: ${esc(state.me.email)}</p>
      <button class="btn2 main wide">Salvar</button><button type="button" id="pBack" class="btn2 wide">Voltar</button><button type="button" id="pOut" class="btn2 wide">Sair da conta</button></form>
      <details class="card" style="margin-top:20px;"><summary style="cursor:pointer;">Apagar minha conta</summary><p>Apaga seus dados e favoritas. As barbearias guardam só o registro dos horários já marcados.</p><div id="dErr" class="err hidden" role="alert"></div><div class="field-group"><label class="field-label" for="dPwd">${state.me.is_google ? 'Escreva APAGAR' : 'Sua senha'}</label><input id="dPwd" type="${state.me.is_google ? 'text' : 'password'}" class="field-input" autocomplete="off"></div><button type="button" id="dGo" class="btn2 wide" style="border-color:var(--danger);">Apagar para sempre</button></details>
      <p style="margin-top:14px;font-size:13px;"><a href="/privacidade">Privacidade</a> · <a href="/termos">Termos</a></p>`;
    $('dGo').onclick = once($('dGo'), async () => { const a = await api('/api/public/client/delete-account', { password: $('dPwd').value, confirm: $('dPwd').value.trim() }); if (!a.ok) return fail('dErr', a.data.error); state.me = null; state.found = null; auth(); });
    $('pName').value = state.me.name; $('pPhone').value = state.me.phone || '';
    $('pBack').onclick = home;
    $('pOut').onclick = async () => { await api('/api/public/client/logout', {}); state.me = null; state.found = null; auth(); };
    $('pFile').onchange = async () => { try { avatar = await shrink($('pFile').files[0]); $('pPh').innerHTML = photo({ avatar }); } catch { fail('pErr', 'Não conseguimos abrir essa foto. Escolha outra.'); } };
    $('pForm').onsubmit = once($('pForm').querySelector('.main'), async () => {
      const r = await api('/api/public/client/profile', { name: $('pName').value.trim(), phone: $('pPhone').value.trim(), phone2: state.me.phone2 || '', birthday: state.me.birthday || '', avatar }, 'PUT');
      if (!r.ok) return fail('pErr', r.data.error);
      state.me = r.data.account; home();
    });
  }
  $('btnMe').onclick = profile;

  async function loadBookings() { const r = await api('/api/public/client/bookings'); if (r.ok) { Object.assign(state, { bookings: r.data.bookings, past: r.data.past, favorites: r.data.favorites }); paintBookings(); } }
  async function start() {
    const r = await api('/api/public/client/me');
    if (!r.ok) { root.innerHTML = `<p class="err">${esc(r.data.error)}</p><button class="btn2 wide" id="again">Tentar de novo</button>`; $('again').onclick = start; return; }
    state.me = r.data.account;
    if (!state.me || state.me.shop_only) return auth();
    home(); await loadBookings();
  }
  setInterval(() => { if (!document.querySelector('#mine details[open]')) paintBookings(); }, 30000); // an open list is not closed in the person's hand
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.me) loadBookings(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const asked = new URLSearchParams(location.search).get('confirmar');
  if (asked) { history.replaceState({}, '', '/buscar'); claim(asked); } else start();
})();
