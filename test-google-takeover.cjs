'use strict';
// Someone registers another person's e-mail first; the real owner enters later with Google.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.env.UB_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ub-g-')), 'x.sqlite');
Object.assign(process.env, { UB_VAULT_SECRET: '', RESEND_API_KEY: '', VERCEL: '', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'sec', UB_CLOUD_URL: 'http://127.0.0.1:9' });
const real = globalThis.fetch; const E = 'dono@exemplo.test';
globalThis.fetch = async (u, o) => (String(u).includes('google') ? new Response(JSON.stringify({ access_token: 't', id_token: 'x', email: E, email_verified: true, verified_email: true, name: 'Dono', sub: '1', id: '1' }), { status: 200 }) : real(u, o));
const { server } = require('./server.cjs');
server.listen(0, '127.0.0.1', async () => {
  const B = `http://127.0.0.1:${server.address().port}`; const post = (u, b) => real(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const cookie = (r, n) => r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${n}=`));
  const enter = async () => { const s = await real(`${B}/api/auth/google/start`, { redirect: 'manual' }); const st = new URL(s.headers.get('location')).searchParams.get('state'); return real(`${B}/api/auth/google/callback?code=c&state=${encodeURIComponent(st)}`, { redirect: 'manual', headers: { Cookie: cookie(s, 'ub_oauth_state') } }); };
  const me = async (c) => (await (await real(`${B}/api/auth/me`, { headers: { Cookie: c } })).json()).authenticated;
  try {
    const thief = cookie(await post('/api/auth/register', { email: E, password: 'Intruso2027!' }), 'ub_session'); assert.equal(await me(thief), true);
    const g = await enter(); const owner = cookie(g, 'ub_session'); assert.ok(owner, `google: ${g.status} ${g.headers.get('location')}`); assert.equal(await me(owner), true);
    assert.equal(await me(thief), false, 'old session must stop'); assert.equal((await post('/api/auth/login', { email: E, password: 'Intruso2027!' })).status, 401);
    await enter(); assert.equal(await me(owner), true, 'a second Google sign-in keeps the owner signed in');
    console.log('GOOGLE_TAKEOVER_TEST_PASS'); process.exit(0);
  } catch (e) { console.error(e.message); process.exit(1); }
});
