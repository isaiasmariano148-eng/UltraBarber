'use strict';
// Sign-up by code, new device, personal access per shop and the finder, with a fake mailbox and a fake map.
// "--serve" keeps it running for a browser check.
const assert = require('node:assert/strict'); const { execFileSync, spawn } = require('node:child_process'); const fs = require('node:fs'); const http = require('node:http'); const os = require('node:os'); const path = require('node:path'); const tls = require('node:tls');
if (!process.env.UB_TEST_DIR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ub-access-')); const cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', cert, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const kid = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, UB_TEST_DIR: dir } });
  kid.on('exit', (c) => process.exit(c ?? 1)); process.on('SIGTERM', () => kid.kill());
  return;
}
const dir = process.env.UB_TEST_DIR; const mails = []; let mailUp = true; const asked = [];
const box = tls.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (c) => {
  let data = false; let text = ''; c.setEncoding('utf8'); c.on('error', () => {}); c.write('220 hi\r\n');
  c.on('data', (d) => {
    if (data) { text += d; if (text.endsWith('\r\n.\r\n')) { const html = Buffer.from(text.split('\r\n\r\n').slice(1).join('').replace(/\r\n\.\r\n$/, '').replace(/\s/g, ''), 'base64').toString(); mails.push({ to: text.match(/To: <([^>]*)>/)[1], html }); data = false; text = ''; c.write('250 ok\r\n'); } return; }
    if (d.startsWith('EHLO')) c.write('250-localhost\r\n250 AUTH PLAIN\r\n'); else if (d.startsWith('AUTH')) c.write(mailUp ? '235 ok\r\n' : '535 no\r\n'); else if (d.startsWith('DATA')) { data = true; c.write('354 go\r\n'); } else if (d.startsWith('QUIT')) c.end('221 bye\r\n'); else c.write('250 ok\r\n');
  });
});
const map = http.createServer((q, s) => {
  asked.push(q.url); const u = new URL(q.url, 'http://x'); s.setHeader('Content-Type', 'application/json');
  s.end(JSON.stringify(u.searchParams.get('viewbox') ? [
    { name: 'Barbearia do Mapa', lat: '-21.765', lon: '-43.35', extratags: { phone: '+55 32 98888-7777' }, address: { road: 'Rua B', house_number: '9', city: 'Juiz de Fora' } },
    { name: 'Salão <b>Fixo</b>', lat: '-21.77', lon: '-43.36', extratags: { phone: '+55 32 3211-0000' }, address: { road: 'Rua C' } }, { name: '', lat: '-21.7', lon: '-43.3' }
  ] : /lugar nenhum/i.test(u.searchParams.get('q')) ? [] : [{ lat: '-21.76', lon: '-43.35' }]));
});
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const person = (B) => { const jar = {}; return async (u, body, method) => {
  const r = await fetch(B + u, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'x-forwarded-for': '10.0.0.' + Math.ceil(Math.random() * 250) }, body: body ? JSON.stringify(body) : undefined });
  for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/); if (v) jar[k] = v; else delete jar[k]; }
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}; };
const lastTo = (to) => mails.filter((m) => m.to === to).at(-1)?.html || '';
const codeTo = (to) => lastTo(to).match(/monospace;">([^<]+)</)[1];
(async () => {
  Object.assign(process.env, { UB_SMTP_HOST: 'localhost', UB_SMTP_PORT: String(await listen(box)), UB_SMTP_USER: 'dono@exemplo.test', UB_SMTP_PASS: 'x', UB_MAP_URL: `http://127.0.0.1:${await listen(map)}/search`, UB_DB_PATH: path.join(dir, 'x.sqlite'), UB_VAULT_SECRET: '', RESEND_API_KEY: '', VERCEL: '', UB_CLOUD_URL: 'http://127.0.0.1:9' });
  const { server, db } = require('./server.cjs'); const B = `http://127.0.0.1:${await listen(server)}`;
  const later = (table, col, mail) => db.prepare(`UPDATE ${table} SET ${col} = ? WHERE email = ?`).run(new Date(Date.now() - 61000).toISOString(), mail);
  const profile = { name: 'Dono Um', cpf: '52998224725', birth_date: '1990-01-01', phone: '32999990001', recovery_phone: '32999990002', recovery_email: 'outro@exemplo.test', shop_name: 'Barbearia Um', address: 'Rua A, 10, Juiz de Fora, MG', owner_whatsapp: '32999990001', phone_is_pix: true, pix_key: '32999990001' };
  async function newShop(mail, name) {
    const p = person(B); const r = await p('/api/auth/register', { name: 'Dono', email: mail, password: 'Senha2027!' }); assert.equal(r.status, 202, JSON.stringify(r));
    assert.equal((await p('/api/auth/me')).authenticated, false, 'nothing opens before the code');
    const ok = await p('/api/auth/verify-email-code', { email: mail, code: codeTo(mail), password: 'Senha2027!' }); assert.equal(ok.status, 200, JSON.stringify(ok));
    assert.equal((await p('/api/auth/me')).authenticated, true);
    const s = await p('/api/profile', { ...profile, shop_name: name }, 'PUT'); assert.equal(s.status, 200, JSON.stringify(s)); return p;
  }
  // --- owner sign-up
  const a = person(B); const mail = 'um@exemplo.test';
  await a('/api/auth/register', { name: 'Dono', email: mail, password: 'Senha2027!' });
  assert.match(codeTo(mail), /^UB-\d{6}$/); assert.doesNotMatch(lastTo(mail), /href=/);
  assert.equal((await a('/api/auth/login', { email: mail, password: 'Senha2027!' })).needs_verification, true);
  assert.equal((await a('/api/auth/verify-email-code', { email: mail, code: '000000', password: 'Senha2027!' })).status, 401);
  assert.equal((await a('/api/auth/resend-verification', { email: mail })).status, 429, 'waits one minute');
  const old = codeTo(mail); db.prepare("UPDATE users SET email_verify_sent_at = ? WHERE email = ?").run(new Date(Date.now() - 16 * 60000).toISOString(), mail);
  assert.equal((await a('/api/auth/verify-email-code', { email: mail, code: old, password: 'Senha2027!' })).status, 410, 'expires');
  assert.equal((await a('/api/auth/resend-verification', { email: mail })).status, 200);
  for (let i = 0; i < 5; i += 1) await a('/api/auth/verify-email-code', { email: mail, code: '000000', password: 'Senha2027!' });
  assert.equal((await a('/api/auth/verify-email-code', { email: mail, code: old, password: 'Senha2027!' })).status, 429, 'five tries');
  later('users', 'email_verify_sent_at', mail);
  const one = await newShop(mail, 'Barbearia Um'); const two = await newShop('dois@exemplo.test', 'Barbearia Dois');
  assert.equal((await one('/api/auth/verify-email-code', { email: mail, code: codeTo(mail), password: 'Senha2027!' })).status, 409, 'the code alone never opens a confirmed account');
  assert.equal((await one('/api/auth/register', { name: 'X', email: mail, password: 'Outra2027!' })).status, 409);
  // --- new device
  const d = person(B); const first = await d('/api/auth/login', { email: mail, password: 'Senha2027!' }); assert.equal(first.status, 403); assert.equal(first.needs_access_code, true);
  assert.equal((await d('/api/auth/send-access-code', { email: mail, password: 'errada' })).status, 401);
  later('users', 'email_verify_sent_at', mail); const n = mails.length; assert.equal((await d('/api/auth/send-access-code', { email: mail, password: 'Senha2027!' })).status, 200); assert.equal(mails.length, n + 1);
  assert.equal((await d('/api/auth/login', { email: mail, password: 'Senha2027!', access_code: 'UB-000000' })).ok, undefined);
  assert.equal((await d('/api/auth/login', { email: mail, password: 'Senha2027!', access_code: codeTo(mail) })).ok, true);
  await d('/api/auth/logout', {}); assert.equal((await d('/api/auth/login', { email: mail, password: 'Senha2027!' })).ok, true, 'known device needs no code');
  // --- personal access
  const mk = async (p, name) => (await p('/api/clients', { name, phone: '32988887777', email: 'cli@exemplo.test' })).client;
  const c1 = await mk(one, 'Cliente'); const c2 = await mk(two, 'Cliente'); assert.equal(c1.email, 'cli@exemplo.test');
  assert.equal((await one('/api/clients', { name: 'Ruim', email: 'a@b' })).status, 400);
  const w1 = await one('/api/clients/send-access', { client_ids: [c1.id, c2.id], channel: 'whatsapp' }); assert.equal(w1.messages.length, 1, 'never reaches another shop');
  const w2 = await two('/api/clients/send-access', { client_ids: [c2.id], channel: 'whatsapp' });
  const codeOf = (w) => decodeURIComponent(w.messages[0].url).match(/acesso=([A-Z0-9]{8})/)[1]; const k1 = codeOf(w1); const k2 = codeOf(w2); assert.notEqual(k1, k2);
  const e1 = await one('/api/clients/send-access', { client_ids: [c1.id], channel: 'email' }); assert.equal(e1.sent, 1); assert.ok(lastTo('cli@exemplo.test').includes(k1));
  const meS = await one('/api/auth/me'); const u1 = meS.user.id; const slug1 = meS.settings.public_slug; const u2 = (await two('/api/auth/me')).user.id;
  const cli = person(B); assert.equal((await cli('/api/public/client/access', { code: 'AAAA-AAAA' })).status, 404);
  const ent = await cli('/api/public/client/access', { code: `${k1.slice(0, 4)}-${k1.slice(4)}`.toLowerCase() }); assert.equal(ent.ok, true); assert.equal(ent.slug, slug1);
  const mine = await cli(`/api/public/client/me?uid=${u1}`); assert.equal(mine.account.shop_only, true); assert.equal((await cli(`/api/public/client/me?uid=${u2}`)).authenticated, false, 'valid in one shop only');
  assert.equal((await cli('/api/clients')).status, 401, 'client never reaches the shop side');
  const shop = await cli(`/api/public/shop?uid=${u1}`); const day = new Date(Date.now() + 86400000 - 3 * 3600000).toISOString().slice(0, 10);
  const book = async (p, time, phone = '32988887777') => p('/api/public/book', { uid: u1, service_id: shop.services[0].id, barber_id: shop.barbers[0].id, scheduled_at: `${day}T${time}`, client_name: 'Cliente', client_phone: phone });
  const b1 = await book(cli, '10:00'); assert.ok(b1.ok, JSON.stringify(b1));
  assert.equal((await cli(`/api/public/client/me?uid=${u1}`)).history.length, 1); assert.equal(db.prepare('SELECT COUNT(*) c FROM clients WHERE uid = ? AND phone LIKE ?').get(u1, '%8888%').c, 1, 'no duplicated client');
  await one('/api/clients/send-access', { client_ids: [c1.id], channel: 'whatsapp', renew: true });
  assert.equal((await cli(`/api/public/client/me?uid=${u1}`)).authenticated, false, 'changed code closes the old access'); assert.equal((await cli('/api/public/client/access', { code: k1 })).status, 404);
  // --- finder account
  const f = person(B); const fm = 'busca@exemplo.test'; assert.equal((await f('/api/public/finder')).status, 401);
  const reg = { name: 'Bia Busca', email: fm, phone: '32977776666', password: 'Busca2027!' }; assert.equal((await f('/api/public/client/register', reg)).needs_code, true);
  assert.equal((await f('/api/public/client/login', { email: fm, password: reg.password })).needs_code, true); assert.equal((await f('/api/public/client/verify', { email: fm, code: '111', password: reg.password })).status, 401);
  assert.equal((await f('/api/public/client/verify', { email: fm, code: codeTo(fm), password: reg.password })).ok, true); assert.equal((await f('/api/public/client/verify', { email: fm, code: codeTo(fm), password: reg.password })).status, 409);
  let r = await f('/api/public/finder?lat=-21.761&lng=-43.351'); assert.equal(r.shops.length, 2); r = await f('/api/public/finder?lat=-21.761&lng=-43.351');
  assert.ok(r.shops.every((x) => x.km < 1), 'address placed on the map'); assert.equal(r.others.length, 2); assert.equal(r.others[0].whatsapp, '5532988887777'); assert.equal(r.others[1].whatsapp, '', 'fixed line has no WhatsApp');
  assert.ok(!JSON.stringify(r).includes(mail) && !JSON.stringify(r).includes('52998224725'), 'no owner data'); assert.ok(asked.every((x) => !x.includes('21.761')), 'exact position never leaves');
  assert.equal((await f('/api/public/finder?lat=-23.55&lng=-46.63')).shops.length, 0, 'far shops are not near'); assert.equal((await f('/api/public/finder?place=lugar%20nenhum')).status, 404); assert.equal((await f('/api/public/finder?q=dois')).shops.length, 1);
  await two('/api/profile', { ...profile, shop_name: 'Barbearia Dois', in_directory: false }, 'PUT'); assert.equal((await f('/api/public/finder?q=dois')).shops.length, 0, 'shop can leave the list');
  const b2 = await book(f, '11:00', '32977776666'); assert.ok(b2.ok, JSON.stringify(b2)); const mineAll = await f('/api/public/client/bookings'); assert.equal(mineAll.bookings.length, 1); assert.equal(mineAll.bookings[0].shop_name, 'Barbearia Um');
  assert.equal((await person(B)('/api/public/client/bookings')).status, 401);
  assert.equal((await f('/api/public/client/profile', { name: 'Bia', avatar: 'javascript:alert(1)' }, 'PUT')).status, 400);
  for (const u of ['/buscar', '/buscar.js', '/buscar-lang.js', '/buscar.webmanifest']) assert.equal((await fetch(B + u)).status, 200, u);
  // --- client forgot the password (a new database used to miss a column here)
  assert.equal((await f('/api/public/client/recover/request', { email: fm })).ok, true); const rc = lastTo(fm).match(/>(\d{6})</)[1];
  assert.equal((await f('/api/public/client/recover/confirm', { email: fm, code: '000000', new_password: 'Nova2027!' })).status, 400);
  assert.equal((await f('/api/public/client/recover/confirm', { email: fm, code: rc, new_password: 'Nova2027!' })).ok, true); assert.equal((await person(B)('/api/public/client/login', { email: fm, password: 'Nova2027!' })).ok, true);
  // --- places added by people
  const g2 = person(B); await g2('/api/public/client/register', { ...reg, email: 'g2@exemplo.test' }); await g2('/api/public/client/verify', { email: 'g2@exemplo.test', code: codeTo('g2@exemplo.test'), password: reg.password });
  const px = 'data:image/png;base64,iVBORw0KGgo='; const pl = { name: 'Barba Nova', phone: '(32) 97777-1234', address: 'Rua Z, 3, Juiz de Fora', photo: px };
  assert.equal((await person(B)('/api/public/places', pl)).status, 401); assert.equal((await f('/api/public/places', { ...pl, phone: '123' })).status, 400); assert.equal((await f('/api/public/places', { ...pl, phone: '+55 32 99999-0001' })).status, 409, 'shop already in the system');
  const np = await f('/api/public/places', pl); assert.equal(np.status, 201, JSON.stringify(np)); assert.equal(np.whatsapp, '5532977771234'); assert.equal((await f('/api/public/places', pl)).status, 409);
  const near = async (p) => (await p('/api/public/finder?lat=-21.761&lng=-43.351')).others.find((x) => x.added); let seen = await near(g2); assert.equal(seen.confirmed, false); assert.equal(seen.photo, '', 'photo waits'); assert.equal(seen.token, undefined, 'link stays with who added'); assert.equal((await near(f)).token, np.token);
  const z = person(B); assert.equal((await z('/api/public/places/claim?token=' + 'a'.repeat(36))).status, 404); assert.equal((await z('/api/public/places/claim?token=' + np.token)).name, 'Barba Nova');
  assert.equal((await z('/api/public/places/claim', { token: np.token, code: '000000' })).status, 410); assert.equal((await z('/api/public/places/claim', { token: np.token, email: 'nova@exemplo.test' })).sent, true); assert.equal((await z('/api/public/places/claim', { token: np.token, email: 'nova@exemplo.test' })).status, 429);
  assert.equal((await z('/api/public/places/claim', { token: np.token, code: '000000' })).status, 401); assert.equal((await z('/api/public/places/claim', { token: np.token, code: codeTo('nova@exemplo.test') })).confirmed, true); assert.equal((await z('/api/public/places/claim', { token: np.token, email: 'x@exemplo.test' })).status, 409);
  seen = await near(g2); assert.equal(seen.confirmed, true); assert.equal(seen.photo, px); assert.ok(!JSON.stringify(seen).includes('nova@'), 'shop e-mail stays private');
  for (const [k, p] of [[1, f], [1, f], [1, g2]]) assert.equal((await p('/api/public/places/report', { id: np.id })).ok, true, k); assert.ok(await near(g2), 'same person counts once'); db.prepare("INSERT INTO place_reports (place_id, account_id, created_at) VALUES (?, 999, '')").run(np.id); assert.equal(await near(g2), undefined, 'three reports hide it');
  // --- favourites, past visits and account removal
  assert.equal((await f('/api/public/client/favorite', { uid: u1 })).ok, true); db.prepare("UPDATE appointments SET status = 'concluido' WHERE client_account_id IS NOT NULL").run(); let bk = await f('/api/public/client/bookings'); assert.equal(bk.favorites.length, 1); assert.equal(bk.past.length, 1); assert.equal(bk.bookings.length, 0);
  assert.equal((await g2('/api/public/appointment/rate', { appointment_id: bk.past[0].id, rating: 1 })).status, 403); assert.equal((await f('/api/public/appointment/rate', { appointment_id: bk.past[0].id, rating: 4 })).ok, true); bk = await f('/api/public/client/bookings'); assert.equal(bk.past[0].client_rating, 4);
  await f('/api/public/client/favorite', { uid: u1, on: false }); assert.equal((await f('/api/public/client/bookings')).favorites.length, 0);
  assert.equal((await g2('/api/public/client/delete-account', { password: 'errada' })).status, 401); assert.equal((await g2('/api/public/client/delete-account', { password: reg.password })).ok, true); assert.equal((await g2('/api/public/client/me')).authenticated, false); assert.equal((await person(B)('/api/public/client/login', { email: 'g2@exemplo.test', password: reg.password })).status, 401);
  // --- owner who came from Google creates a password; who lost the e-mail recovers with phone + code
  const go = person(B); const gm = 'google@exemplo.test'; await go('/api/auth/register', { name: 'G', email: gm, password: 'Senha2027!' }); const ub = codeTo(gm); await go('/api/auth/verify-email-code', { email: gm, code: ub, password: 'Senha2027!' });
  db.prepare('UPDATE users SET google_linked = 1, has_password = 0 WHERE email = ?').run(gm);
  let gp = (await go('/api/profile')).profile; assert.equal(gp.shop_access_code, ub, 'code is ready on the last step'); assert.equal(gp.has_password, false);
  const gs = { ...profile, shop_name: 'Google Cuts', phone: '32955550000', owner_whatsapp: '32955550000', recovery_email: 'aviso@exemplo.test' };
  assert.equal((await go('/api/profile', gs, 'PUT')).needs_password, true); assert.equal((await go('/api/profile', { ...gs, new_password: 'Minha2027!' }, 'PUT')).ok, true);
  gp = (await go('/api/profile')).profile; assert.equal(gp.shop_access_code, '', 'later the code needs the password'); assert.equal(gp.has_password, true);
  assert.equal((await go('/api/profile', { ...gs, new_password: 'Trocada2027!' }, 'PUT')).status, 403, 'changing needs the current password'); assert.equal((await go('/api/profile', { ...gs, new_password: 'Minha2028!', current_password: 'Minha2027!' }, 'PUT')).ok, true);
  const lo = person(B); const lost = { phone: '(32) 95555-0000', access_code: ub, new_email: 'novo@exemplo.test' };
  assert.equal((await lo('/api/auth/lost-email', { ...lost, access_code: 'UB-000000' })).status, 401); assert.equal((await lo('/api/auth/lost-email', { ...lost, phone: '32900000000' })).status, 401); assert.equal((await lo('/api/auth/lost-email', { ...lost, new_email: mail })).status, 409);
  assert.equal((await lo('/api/auth/lost-email', lost)).sent, true); assert.equal((await lo('/api/auth/lost-email', lost)).status, 429); const lc = codeTo('novo@exemplo.test');
  assert.equal((await lo('/api/auth/lost-email', { ...lost, code: '000000', new_password: 'Nova2029!' })).status, 401); assert.equal((await lo('/api/auth/lost-email', { ...lost, new_email: 'outro2@exemplo.test', code: lc, new_password: 'Nova2029!' })).status, 410, 'code belongs to one address');
  assert.equal((await lo('/api/auth/me')).authenticated, false); assert.equal((await lo('/api/auth/lost-email', { ...lost, code: lc, new_password: 'Nova2029!' })).ok, true); assert.equal((await lo('/api/auth/me')).user.email, 'novo@exemplo.test');
  assert.equal((await go('/api/auth/me')).authenticated, false, 'old sessions close'); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(gm).n, 0, 'no ghost account'); assert.match(lastTo(gm), /foi trocado/); assert.match(lastTo('aviso@exemplo.test'), /foi trocado/); assert.equal((await person(B)('/api/auth/login', { email: gm, password: 'Minha2028!' })).ok, undefined);
  for (let i = 0; i < 5; i += 1) await lo('/api/auth/lost-email', { ...lost, access_code: 'UB-000000' }); assert.equal((await lo('/api/auth/lost-email', lost)).status, 429, 'five mistakes a day');
  // --- mailbox down
  mailUp = false; assert.equal((await f('/api/public/client/register', { ...reg, email: 'x@exemplo.test' })).status, 503); mailUp = true;
  console.log('ACCESS_TEST_PASS');
  if (!process.argv.includes('--serve')) process.exit(0);
  http.createServer((q, s) => { const u = new URL(q.url, 'http://x'); if (u.pathname === '/late') { const t = u.searchParams.get('t'); later(t === 'users' ? 'users' : 'client_accounts', t === 'users' ? 'email_verify_sent_at' : 'verify_sent_at', u.searchParams.get('m')); return s.end('ok'); } const m = lastTo(u.searchParams.get('m')); s.end((m.match(/monospace;">([^<]+)</) || m.match(/>(\d{6})</) || [])[1] || ''); }).listen(0, '127.0.0.1', function up() { console.log(JSON.stringify({ B, M: `http://127.0.0.1:${this.address().port}`, u1, slug1, day })); });
})().catch((e) => { console.error(e); process.exit(1); });
