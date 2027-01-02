'use strict';
// Sends e-mail through a normal mailbox (Gmail by default) over TLS, with no extra package.
// UB_SMTP_USER = the mailbox; UB_SMTP_PASS = its app password (never the account password).
const tls = require('node:tls');
const env = (k, d = '') => String(process.env[k] || d).trim();
const settings = () => ({ user: env('UB_SMTP_USER'), pass: env('UB_SMTP_PASS').replace(/\s+/g, ''), host: env('UB_SMTP_HOST', 'smtp.gmail.com'), port: Number(env('UB_SMTP_PORT', '465')), name: env('UB_SMTP_NAME', 'UltraBarber') });
const mailReady = () => { const s = settings(); return Boolean(s.user && s.pass); };
const ADDRESS = /^[^\s@<>"',;:\\()[\]]+@[^\s@<>"',;:\\()[\]]+\.[^\s@<>"',;:\\()[\]]+$/;
const word = (t) => `=?UTF-8?B?${Buffer.from(String(t).replace(/[\r\n]+/g, ' '), 'utf8').toString('base64')}?=`;
const subjectLine = (t) => { const out = []; let part = ''; for (const ch of String(t)) { if (Buffer.byteLength(part + ch) > 42) { out.push(word(part)); part = ''; } part += ch; } out.push(word(part)); return out.join('\r\n '); };

function sendMail({ to, subject, html, timeoutMs = 9000 }) {
  const s = settings();
  return new Promise((resolve, reject) => {
    if (!s.user || !s.pass) return reject(new Error('MAIL_NOT_CONFIGURED'));
    if (!ADDRESS.test(String(to)) || !ADDRESS.test(s.user)) return reject(new Error('MAIL_BAD_ADDRESS'));
    const body = Buffer.from(String(html), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
    const message = [`From: ${word(s.name)} <${s.user}>`, `To: <${to}>`, `Subject: ${subjectLine(subject)}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${require('node:crypto').randomUUID()}@${s.user.split('@')[1]}>`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body].join('\r\n');
    const steps = [[220, 'EHLO ultrabarber'], [250, `AUTH PLAIN ${Buffer.from(`\0${s.user}\0${s.pass}`).toString('base64')}`], [235, `MAIL FROM:<${s.user}>`], [250, `RCPT TO:<${to}>`], [250, 'DATA'], [354, `${message}\r\n.`], [250, 'QUIT']];
    let step = 0; let buffer = ''; let done = false;
    const socket = tls.connect({ host: s.host, port: s.port, servername: s.host });
    const end = (err) => { if (done) return; done = true; clearTimeout(timer); socket.end(); if (err) { socket.destroy(); reject(err); } else resolve({ ok: true }); };
    const timer = setTimeout(() => end(new Error('MAIL_TIMEOUT')), timeoutMs);
    socket.setEncoding('utf8'); socket.on('error', (e) => end(new Error(`MAIL_${e.code || 'NETWORK'}`))); socket.on('close', () => end(new Error('MAIL_CLOSED')));
    socket.on('data', (chunk) => {
      buffer += chunk; let at;
      while (!done && (at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
        if (/^\d{3}-/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (code !== steps[step][0]) return end(new Error(`MAIL_REFUSED_${step}_${code}`)); // never the server text: it can repeat the address
        socket.write(`${steps[step][1]}\r\n`); step += 1; if (step === steps.length) end();
      }
    });
  });
}
module.exports = { sendMail, mailReady };
