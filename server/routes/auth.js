import express from 'express';
import multer from 'multer';
import { get, run, all, tx, nowISO } from '../db.js';
import {
  hashPassword, verifyPassword, sha256, randomToken, createSession, destroySession, revokeAllSessions,
  publicUser, syncOwnerRole, requireAuth, rateLimit, isOwnerEmail,
} from '../lib/auth.js';
import { asEmail, asStr, asPassword, asUsername, fail, bool, asInt } from '../lib/validate.js';
import { VERIFY_TTL_HOURS, RESET_TTL_MINUTES, limits } from '../config.js';
import { sendEmail, mailStatus, baseUrl, verificationEmail, resetEmail } from '../lib/email.js';
import { notify, audit, getSetting } from '../lib/repo.js';
import { saveImageBuffer, removeUploadByUrl } from '../lib/upload.js';

const router = express.Router();
const imgUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: limits.imageMaxBytes, files: 1 } });

function redactMail(token) {
  run("UPDATE email_outbox SET html = ?, text = ?, link = NULL WHERE link LIKE ?", [
    '<p>This link has been used and removed for security.</p>', 'Link consumed.', `%${token}%`,
  ]);
}

function issueToken(userId, kind, ttlMs) {
  run('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ? AND used_at IS NULL', [userId, kind]);
  const token = randomToken(32);
  run('INSERT INTO auth_tokens (token_hash, user_id, kind, created_at, expires_at) VALUES (?,?,?,?,?)', [
    sha256(token), userId, kind, nowISO(), new Date(Date.now() + ttlMs).toISOString(),
  ]);
  return token;
}

function consumeToken(token, kind) {
  const hash = sha256(String(token || ''));
  const row = get('SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = ?', [hash, kind]);
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
    fail(400, 'invalid_token', 'This link is invalid or has expired. Please request a new one.');
  }
  run('UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?', [nowISO(), hash]);
  return row;
}

function deliveryMessage(result, linkPurpose) {
  if (result.delivered) return `We sent the ${linkPurpose} link to your inbox.`;
  if (result.reason === 'not_configured') {
    return `Outgoing email is not configured on this server yet, so the ${linkPurpose} email could not be delivered. Add SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM (or RESEND_API_KEY) in Settings → Environment variables. The Official Owner can also retrieve the link from Admin Studio → Mail.`;
  }
  return `The email provider rejected the ${linkPurpose} message. Check the mail credentials in Settings → Environment variables (details in Admin Studio → Mail).`;
}

// ---------------------------------------------------------------- meta / session
router.get('/me', (req, res) => {
  res.json({ user: req.view || null });
});

// ---------------------------------------------------------------- register
router.post('/register', async (req, res) => {
  rateLimit(`register:${req.ip}`, { max: 12, windowMs: 10 * 60_000 });
  if (getSetting('signup_enabled', true) === false) fail(403, 'signup_closed', 'New registrations are temporarily closed by the administrator.');

  const email = asEmail(req.body?.email);
  const username = asUsername(req.body?.username);
  const password = asPassword(req.body?.password);
  const displayName = req.body?.displayName ? asStr(req.body.displayName, { max: limits.displayName[1], name: 'display name' }) : username;

  if (get('SELECT id FROM users WHERE email = ?', [email])) fail(409, 'email_taken', 'An account with that email already exists. Try logging in instead.');
  if (get('SELECT id FROM users WHERE username = ?', [username])) fail(409, 'username_taken', 'That username is already taken.');

  const ts = nowISO();
  const { lastId: userId } = run(
    `INSERT INTO users (email, username, display_name, password_hash, role, email_verified, verified, created_at, updated_at, last_login_at)
     VALUES (?,?,?,?, 'user', 0, 0, ?, ?, ?)`,
    [email, username, displayName, hashPassword(password), ts, ts, ts],
  );
  createSession(req, res, userId);
  notify(userId, 'account', 'Welcome to MOOD 🎧', 'Your account is ready. Verify your email to unlock everything MOOD has to offer.', '/settings');

  const token = issueToken(userId, 'verify', VERIFY_TTL_HOURS * 3600_000);
  const url = `${baseUrl(req)}/verify?token=${encodeURIComponent(token)}`;
  const mail = verificationEmail({ username: displayName, url, ttlHours: VERIFY_TTL_HOURS });
  const result = await sendEmail({ to: email, ...mail, kind: 'verify', link: url, userId });

  audit({ id: userId, email }, 'register', `${username} registered`);
  const row = get('SELECT * FROM users WHERE id = ?', [userId]);
  const ownerNote = isOwnerEmail(email)
    ? ' This is the registered Official Owner address: verifying it activates the permanent Super Admin role.'
    : '';
  res.status(201).json({
    user: publicUser(syncOwnerRole(row), { self: true }),
    emailDelivery: result.delivered ? 'sent' : result.status,
    emailMessage: deliveryMessage(result, 'verification') + ownerNote,
  });
});

// ---------------------------------------------------------------- login
router.post('/login', (req, res) => {
  const identifier = String(req.body?.email || req.body?.identifier || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!identifier || !password) fail(422, 'invalid_login', 'Enter your email and password.');
  rateLimit(`login:${req.ip}:${identifier}`, { max: 10, windowMs: 10 * 60_000 });

  const row = get('SELECT * FROM users WHERE email = ? OR username = ?', [identifier, identifier]);
  if (!row || !verifyPassword(password, row.password_hash)) fail(401, 'bad_credentials', 'Incorrect email or password.');
  if (!row.is_active) fail(403, 'account_suspended', 'This account has been suspended by the administrator.');

  run('UPDATE users SET last_login_at = ? WHERE id = ?', [nowISO(), row.id]);
  createSession(req, res, row.id);
  const fresh = syncOwnerRole(get('SELECT * FROM users WHERE id = ?', [row.id]));
  res.json({ user: publicUser(fresh, { self: true }) });
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- email verification
router.post('/verify', (req, res) => {
  const raw = String(req.body?.token || '').trim();
  if (!raw) fail(422, 'invalid_token', 'Verification token is missing.');
  const tok = consumeToken(raw, 'verify');
  const row = get('SELECT * FROM users WHERE id = ?', [tok.user_id]);
  if (!row) fail(404, 'not_found', 'Account not found.');
  const ts = nowISO();
  run('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', [ts, row.id]);
  const wasOwner = isOwnerEmail(row.email);
  const fresh = syncOwnerRole(get('SELECT * FROM users WHERE id = ?', [row.id]));
  redactMail(raw);
  notify(row.id, 'security', 'Email verified', wasOwner ? 'Your email is verified and the permanent Official Owner / Super Admin role is active.' : 'Your email address is verified.', '/settings');
  audit({ id: row.id, email: row.email }, 'verify_email', wasOwner ? 'Owner email verified' : 'Email verified');
  if (wasOwner) notify(row.id, 'owner', 'Official Owner activated', 'You now hold permanent SUPER ADMIN access to the Admin Studio.', '/admin');

  if (req.user && req.user.id === row.id) req.view = publicUser(fresh, { self: true });
  res.json({ ok: true, user: req.user && req.user.id === row.id ? publicUser(fresh, { self: true }) : undefined, message: 'Your email address is verified. Welcome to MOOD!' });
});

router.post('/verify/resend', async (req, res) => {
  if (!req.user) fail(401, 'auth_required', 'Please log in first.');
  if (req.user.email_verified) fail(409, 'already_verified', 'Your email address is already verified.');
  rateLimit(`resend:${req.user.id}`, { max: 3, windowMs: 10 * 60_000 });
  const token = issueToken(req.user.id, 'verify', VERIFY_TTL_HOURS * 3600_000);
  const url = `${baseUrl(req)}/verify?token=${encodeURIComponent(token)}`;
  const mail = verificationEmail({ username: req.view.displayName, url, ttlHours: VERIFY_TTL_HOURS });
  const result = await sendEmail({ to: req.user.email, ...mail, kind: 'verify', link: url, userId: req.user.id });
  res.json({ emailDelivery: result.delivered ? 'sent' : result.status, message: deliveryMessage(result, 'verification') });
});

// ---------------------------------------------------------------- forgot / reset password
router.post('/forgot', async (req, res) => {
  const email = asEmail(req.body?.email);
  rateLimit(`forgot:${req.ip}`, { max: 8, windowMs: 10 * 60_000 });
  const st = mailStatus();
  if (!st.configured) {
    // Honest response; identical for existing and non-existing accounts (no enumeration).
    return res.status(503).json({
      error: 'Password reset email delivery is not configured on this server yet.',
      code: 'mail_not_configured',
      message: 'Add SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM (or RESEND_API_KEY) in Settings → Environment variables. Once connected, reset links are emailed to the registered address. The Official Owner can also issue a reset link from Admin Studio → Mail.',
      requiredEnv: st.missing,
    });
  }
  const user = get('SELECT * FROM users WHERE email = ?', [email]);
  let emailDelivery = 'sent';
  if (user) {
    const token = issueToken(user.id, 'reset', RESET_TTL_MINUTES * 60_000);
    const url = `${baseUrl(req)}/reset?token=${encodeURIComponent(token)}`;
    const mail = resetEmail({ username: user.display_name || user.username, url, ttlMinutes: RESET_TTL_MINUTES });
    const result = await sendEmail({ to: user.email, ...mail, kind: 'reset', link: url, userId: user.id });
    if (!result.delivered) emailDelivery = result.status;
    notify(user.id, 'security', 'Password reset requested', 'A password reset link was requested for your account. If this wasn’t you, change your password right away.', '/settings');
  } else {
    await new Promise((r) => setTimeout(r, 250));
  }
  res.json({ emailDelivery, message: 'If an account exists for that address, a password reset link is on its way. Check your inbox and spam folder.' });
});

router.post('/reset', (req, res) => {
  const raw = String(req.body?.token || '').trim();
  if (!raw) fail(422, 'invalid_token', 'Reset token is missing.');
  rateLimit(`reset:${req.ip}`, { max: 10, windowMs: 10 * 60_000 });
  const password = asPassword(req.body?.password);
  const tok = consumeToken(raw, 'reset');
  const row = get('SELECT * FROM users WHERE id = ?', [tok.user_id]);
  if (!row) fail(404, 'not_found', 'Account not found.');
  run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(password), nowISO(), row.id]);
  redactMail(raw);
  revokeAllSessions(row.id);
  createSession(req, res, row.id);
  notify(row.id, 'security', 'Password changed', 'Your MOOD password was reset. All previous sessions were signed out.', '/settings');
  audit({ id: row.id, email: row.email }, 'password_reset', 'Password reset via emailed link');
  res.json({ ok: true, user: publicUser(row, { self: true }), message: 'Password updated. You are now signed in.' });
});

// ---------------------------------------------------------------- authenticated account
router.patch('/password', requireAuth, (req, res) => {
  const current = String(req.body?.currentPassword || '');
  const next = asPassword(req.body?.newPassword);
  if (!verifyPassword(current, req.user.password_hash)) fail(401, 'bad_credentials', 'Your current password is incorrect.');
  run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(next), nowISO(), req.user.id]);
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, req.sessionHash || '']);
  notify(req.user.id, 'security', 'Password changed', 'Your password was changed from account settings.', '/settings');
  audit(req.user, 'password_change', 'Password changed from settings');
  res.json({ message: 'Password updated. Other devices have been signed out.' });
});

router.patch('/profile', requireAuth, (req, res) => {
  const displayName = asStr(req.body?.displayName ?? req.view.displayName, { min: 1, max: limits.displayName[1], name: 'display name', required: true });
  const username = req.body?.username !== undefined ? asUsername(req.body.username) : req.user.username;
  const bio = asStr(req.body?.bio ?? req.user.bio, { max: limits.bio[1], name: 'bio' });
  if (username !== req.user.username && get('SELECT id FROM users WHERE username = ? AND id <> ?', [username, req.user.id])) {
    fail(409, 'username_taken', 'That username is already taken.');
  }
  run('UPDATE users SET display_name = ?, username = ?, bio = ?, updated_at = ? WHERE id = ?', [displayName, username, bio, nowISO(), req.user.id]);
  const fresh = get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(fresh, { self: true }), message: 'Profile updated.' });
});

router.patch('/settings', requireAuth, (req, res) => {
  const notifyEmail = bool(req.body?.notifyEmail);
  run('UPDATE users SET notify_email = ?, updated_at = ? WHERE id = ?', [notifyEmail, nowISO(), req.user.id]);
  const fresh = get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(fresh, { self: true }), message: 'Preferences saved.' });
});

router.post('/avatar', requireAuth, (req, res, next) => {
  imgUpload.single('avatar')(req, res, (err) => {
    if (err) return next(err);
    try {
      if (!req.file) fail(422, 'no_file', 'Choose an image to upload.');
      const saved = saveImageBuffer(req.file.buffer);
      const old = req.user.avatar_url;
      run('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?', [saved.url, nowISO(), req.user.id]);
      if (old) removeUploadByUrl(old);
      const fresh = get('SELECT * FROM users WHERE id = ?', [req.user.id]);
      res.json({ user: publicUser(fresh, { self: true }), avatarUrl: saved.url, message: 'Profile photo updated.' });
    } catch (e) { next(e); }
  });
});

router.delete('/avatar', requireAuth, (req, res) => {
  const old = req.user.avatar_url;
  run('UPDATE users SET avatar_url = NULL, updated_at = ? WHERE id = ?', [nowISO(), req.user.id]);
  if (old) removeUploadByUrl(old);
  const fresh = get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(fresh, { self: true }), message: 'Profile photo removed.' });
});

// ---------------------------------------------------------------- verification badge request (user side)
router.get('/verification', requireAuth, (req, res) => {
  const row = get('SELECT * FROM verification_requests WHERE user_id = ?', [req.user.id]);
  res.json({ request: row || null, verified: !!req.view.verified, isOwner: req.view.isOwner });
});

router.post('/verification', requireAuth, (req, res) => {
  if (req.view.verified || req.view.isOwner) fail(409, 'already_verified', 'Your profile already carries a verified badge.');
  if (getSetting('verification_requests_enabled', true) === false) fail(403, 'closed', 'Verification requests are currently closed.');
  rateLimit(`verreq:${req.user.id}`, { max: 3, windowMs: 24 * 3600_000 });
  if (!req.user.email_verified) fail(403, 'email_unverified', 'Verify your email address before requesting profile verification.');
  const statement = asStr(req.body?.statement, { min: 30, max: 600, name: 'statement', required: true });
  const links = asStr(req.body?.links ?? '', { max: 400, name: 'links' });
  const existing = get('SELECT * FROM verification_requests WHERE user_id = ?', [req.user.id]);
  if (existing && existing.status === 'pending') fail(409, 'pending', 'You already have a verification request under review.');
  const ts = nowISO();
  if (existing) {
    run("UPDATE verification_requests SET statement = ?, links = ?, status = 'pending', review_note = '', reviewed_by = NULL, reviewed_at = NULL, created_at = ? WHERE user_id = ?", [statement, links, ts, req.user.id]);
  } else {
    run("INSERT INTO verification_requests (user_id, statement, links, status, created_at) VALUES (?,?,?, 'pending', ?)", [req.user.id, statement, links, ts]);
  }
  notify(req.user.id, 'verification', 'Verification request received', 'The administrator will review your verification request. You will be notified when its status changes.', '/settings');
  const owner = get('SELECT id FROM users WHERE email = ?', [process.env.OWNER_EMAIL || 'alexodubekun1@gmail.com']);
  if (owner) notify(owner.id, 'admin', 'New verification request', `${req.view.displayName} (@${req.view.username}) requested profile verification.`, '/admin?tab=verification');
  audit(req.user, 'verification_request', `Requested verification`);
  res.status(201).json({ message: 'Verification request submitted. You will be notified once it is reviewed.' });
});

// public profile
router.get('/users/:username', (req, res) => {
  const row = get('SELECT * FROM users WHERE username = ?', [String(req.params.username || '').toLowerCase()]);
  if (!row || !row.is_active) fail(404, 'not_found', 'User not found.');
  const profile = publicUser(row, { self: req.user && req.user.id === row.id });
  const followers = get('SELECT COUNT(*) AS c FROM user_follows WHERE user_id = ?', [row.id]).c;
  const playlists = get('SELECT COUNT(*) AS c FROM playlists WHERE user_id = ?', [row.id]).c;
  const followedArtists = all(
    `SELECT ar.* FROM user_follows f JOIN artists ar ON ar.id = f.artist_id WHERE f.user_id = ? ORDER BY f.created_at DESC LIMIT 12`, [row.id],
  ).map((a) => ({ id: a.id, name: a.name, slug: a.slug, imageUrl: a.image_url, audiusId: a.audius_id, verified: !!a.verified }));
  res.json({ profile, stats: { following: followers, playlists }, followedArtists });
});

export default router;
