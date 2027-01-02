'use strict';
// A fake mailbox over TLS: the message must arrive whole, and a refusal must be reported without leaking the password.
const assert = require('node:assert/strict'); const { execFileSync } = require('node:child_process'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const tls = require('node:tls');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ub-mail-')); const key = path.join(dir, 'k.pem'); const cert = path.join(dir, 'c.pem');
if (!process.env.UB_TEST_DIR) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  execFileSync(process.execPath, [__filename], { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, UB_TEST_DIR: dir } }); process.exit(0);
}
const from = process.env.UB_TEST_DIR; let mode = 'ok'; const got = [];
const box = tls.createServer({ key: fs.readFileSync(path.join(from, 'k.pem')), cert: fs.readFileSync(path.join(from, 'c.pem')) }, (c) => {
  let data = false; let text = ''; c.setEncoding('utf8'); c.on('error', () => {}); if (mode === 'mute') return; c.write('220 hi\r\n');
  c.on('data', (d) => { if (data) { text += d; if (text.endsWith('\r\n.\r\n')) { got.push(text); data = false; text = ''; c.write('250 ok\r\n'); } return; }
    if (d.startsWith('EHLO')) c.write('250-localhost\r\n250-SIZE 1000\r\n250 AUTH PLAIN\r\n'); else if (d.startsWith('AUTH')) { got.push(d); c.write(mode === 'denied' ? '535 bad credentials for dono@exemplo.test\r\n' : '235 ok\r\n'); } else if (d.startsWith('DATA')) { data = true; c.write('354 go\r\n'); } else if (d.startsWith('QUIT')) c.end('221 bye\r\n'); else { got.push(d); c.write('250 ok\r\n'); } });
});
box.listen(0, '127.0.0.1', async () => {
  const { sendMail, mailReady } = require('./mail.cjs');
  try {
    assert.equal(mailReady(), false); await assert.rejects(sendMail({ to: 'a@b.co', subject: 's', html: 'h' }), /NOT_CONFIGURED/);
    Object.assign(process.env, { UB_SMTP_HOST: 'localhost', UB_SMTP_PORT: String(box.address().port), UB_SMTP_USER: 'dono@exemplo.test', UB_SMTP_PASS: 'abcd efgh ijkl mnop' }); assert.equal(mailReady(), true);
    const html = `<p>Olá, João! Código 123456 ✂️</p>\n.\n${'x'.repeat(500)}`; const subject = 'UltraBarber — Código de recuperação de senha: 123456';
    await sendMail({ to: 'cliente@exemplo.test', subject, html });
    assert.equal(Buffer.from(got[0].split(' ')[2], 'base64').toString(), '\0dono@exemplo.test\0abcdefghijklmnop'); assert.match(got[1], /^MAIL FROM:<dono@exemplo\.test>/); assert.match(got[2], /^RCPT TO:<cliente@exemplo\.test>/);
    const [head, body] = got[3].split('\r\n\r\n'); assert.equal(Buffer.from(body.replace(/\r\n\.\r\n$/, '').replace(/\s/g, ''), 'base64').toString(), html);
    const read = head.replace(/\r\n /g, '').match(/Subject: (.*)/)[1].replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, 'base64').toString()); assert.equal(read, subject);
    assert.ok(got[3].split('\r\n').every((l) => l.length <= 100));
    await assert.rejects(sendMail({ to: 'a@b.co>\r\nRCPT TO:<x@y.co', subject: 's', html: 'h' }), /BAD_ADDRESS/);
    mode = 'denied'; await assert.rejects(sendMail({ to: 'a@b.co', subject: 's', html: 'h' }), (e) => e.message === 'MAIL_REFUSED_2_535');
    mode = 'mute'; await assert.rejects(sendMail({ to: 'a@b.co', subject: 's', html: 'h', timeoutMs: 400 }), /TIMEOUT/);
    mode = 'ok'; got.length = 0; process.env.UB_DB_PATH = path.join(from, 'x.sqlite'); Object.assign(process.env, { UB_VAULT_SECRET: '', RESEND_API_KEY: '', VERCEL: '', UB_CLOUD_URL: 'http://127.0.0.1:9' });
    const { server } = require('./server.cjs');
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); const B = `http://127.0.0.1:${server.address().port}`; const post = (u, b) => fetch(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.equal((await (await fetch(`${B}/health`)).json()).mail_ready, true);
    assert.ok((await post('/api/auth/register', { email: 'novo@exemplo.test', password: 'Senha2027!' })).ok); assert.ok(got.some((g) => g.includes('To: <novo@exemplo.test>')), 'welcome message sent');
    console.log('MAIL_TEST_PASS'); process.exit(0);
  } catch (e) { console.error(e); process.exit(1); }
});
