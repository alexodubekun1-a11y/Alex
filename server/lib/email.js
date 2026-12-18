import nodemailer from 'nodemailer';
import { MAIL, PUBLIC_URL } from '../config.js';
import { run, nowISO } from '../db.js';

// Delivery status is always honest: email is only reported as sent when a real provider accepted it.
export function mailStatus() {
  if (MAIL.resendKey) return { configured: true, provider: 'resend', from: MAIL.from };
  if (MAIL.host && MAIL.user && MAIL.pass) return { configured: true, provider: 'smtp', from: MAIL.from };
  const missing = [];
  if (!MAIL.resendKey) {
    if (!MAIL.host) missing.push('SMTP_HOST');
    if (!MAIL.user) missing.push('SMTP_USER');
    if (!MAIL.pass) missing.push('SMTP_PASS');
  }
  return { configured: false, provider: 'none', from: MAIL.from, missing };
}

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: MAIL.host, port: MAIL.port, secure: MAIL.secure,
      auth: { user: MAIL.user, pass: MAIL.pass },
      connectionTimeout: 12000, greetingTimeout: 8000, socketTimeout: 20000,
    });
  }
  return transporter;
}

export async function sendEmail({ to, subject, html, text, kind, link = null, userId = null }) {
  const st = mailStatus();
  let status = 'queued';
  let error = null;
  let provider = st.provider === 'none' ? 'none' : st.provider;

  if (provider === 'resend') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${MAIL.resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: MAIL.from, to: [to], subject, html, text }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        error = `Resend rejected the message (${res.status}): ${body.slice(0, 200)}`;
        status = 'failed';
      } else {
        status = 'sent';
      }
    } catch (e) {
      status = 'failed';
      error = String(e.message || e).slice(0, 300);
    }
  } else if (provider === 'smtp') {
    try {
      await getTransporter().sendMail({ from: MAIL.from, to, subject, html, text });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = String(e.message || e).slice(0, 300);
    }
  } else {
    status = 'queued';
    error = 'Outgoing email is not configured on this server yet.';
  }

  const { lastId } = run(
    'INSERT INTO email_outbox (to_email, user_id, kind, subject, html, text, link, status, provider, error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [to, userId, kind, subject, html, text, link, status, provider, error, nowISO()],
  );
  // keep the outbox bounded
  run('DELETE FROM email_outbox WHERE id <= (SELECT MAX(id) - 400 FROM email_outbox)');

  return { delivered: status === 'sent', status, provider, error, outboxId: lastId, reason: status === 'queued' ? 'not_configured' : status === 'failed' ? 'provider_error' : null };
}

export function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

const shell = (title, body, cta, url) => `<!doctype html><html><body style="margin:0;background:#1b1208;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#fff8ee">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
  <div style="font-size:26px;font-weight:800;letter-spacing:5px;color:#ffb347">MOOD</div>
  <div style="margin-top:20px;background:rgba(255,255,255,.07);border:1px solid rgba(255,220,170,.2);border-radius:20px;padding:28px">
    <h1 style="margin:0 0 12px;font-size:22px;color:#fff">${title}</h1>
    <p style="margin:0 0 20px;line-height:1.6;color:#f4e6d2">${body}</p>
    ${cta ? `<a href="${url}" style="display:inline-block;background:linear-gradient(135deg,#ffb347,#ff7a3d);color:#2a1405;font-weight:700;text-decoration:none;padding:13px 24px;border-radius:999px">${cta}</a>
    <p style="margin:18px 0 0;font-size:12px;color:#c9b49a;word-break:break-all">Or paste this link into your browser:<br>${url}</p>` : ''}
  </div>
  <p style="font-size:12px;color:#a08a71;margin-top:18px">Goldenhour listening, made personal. If you didn't request this email you can safely ignore it.</p>
</div></body></html>`;

export function verificationEmail({ username, url, ttlHours }) {
  return {
    subject: 'Verify your MOOD email address',
    html: shell(`Welcome to MOOD, ${username}`, `Confirm this email address to finish setting up your account. This link expires in ${ttlHours} hours.`, 'Verify email address', url),
    text: `Welcome to MOOD, ${username}!\n\nVerify your email address (link expires in ${ttlHours} hours):\n${url}\n`,
  };
}

export function resetEmail({ username, url, ttlMinutes }) {
  return {
    subject: 'Reset your MOOD password',
    html: shell(`Password reset requested`, `Hi ${username}, we received a request to reset your MOOD password. This link expires in ${ttlMinutes} minutes and can be used once.`, 'Choose a new password', url),
    text: `Hi ${username},\n\nReset your MOOD password (expires in ${ttlMinutes} minutes):\n${url}\n\nIf you didn't request this, ignore this email.\n`,
  };
}

export function noticeEmail({ username, title, body, url }) {
  return {
    subject: `MOOD · ${title}`,
    html: shell(title, `Hi ${username}, ${body}`, url ? 'Open MOOD' : '', url || ''),
    text: `Hi ${username},\n\n${title}\n${body}\n${url ? '\n' + url : ''}\n`,
  };
}
