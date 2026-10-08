/**
 * Admin authentication — email + password login issuing HMAC-signed tokens.
 * Supports a root admin from .env plus staff accounts stored in the DB.
 */
const { createHmac, timingSafeEqual, scryptSync, randomBytes } = require('crypto');
const { db } = require('../services/db.js');

const TOKEN_TTL_MS = Number(process.env.ADMIN_SESSION_HOURS || 12) * 3600 * 1000;

function secret() {
  return process.env.ADMIN_JWT_SECRET || process.env.ADMIN_PASSWORD || 'dev-insecure-secret-change-me';
}

/* ── Password hashing ── */
function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const parts = stored.split(':');
  try {
    const test = scryptSync(password, parts[0], 64);
    const ref = Buffer.from(parts[1], 'hex');
    return test.length === ref.length && timingSafeEqual(test, ref);
  } catch { return false; }
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  return timingSafeEqual(A, B);
}

/* ── Tokens ── */
function signToken(payload) {
  const body = Object.assign({}, payload, { exp: Date.now() + TOKEN_TTL_MS });
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = createHmac('sha256', secret()).update(encoded).digest('base64url');
  return encoded + '.' + sig;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  const expected = createHmac('sha256', secret()).update(parts[0]).digest('base64url');
  if (!safeEqual(parts[1], expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch { return null; }
}

/* ── Login ── */
function login(email, password) {
  email = String(email || '').trim().toLowerCase();
  password = String(password || '');
  if (!email || !password) return { ok: false, error: 'Email and password required' };

  const rootEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const rootPass = process.env.ADMIN_PASSWORD || '';

  // TEMPORARY DEBUG — remove this block once login is confirmed working.
  // Never logs the actual password/email values, only lengths and a match flag.
  console.log('[login-debug]', {
    envEmailSet: !!rootEmail,
    envPasswordSet: !!rootPass,
    envEmailLength: rootEmail.length,
    envPasswordLength: rootPass.length,
    submittedEmailLength: email.length,
    submittedPasswordLength: password.length,
    emailsMatch: email === rootEmail,
  });

  if (rootEmail && rootPass && email === rootEmail) {
    if (!safeEqual(password, rootPass)) return { ok: false, error: 'Invalid credentials' };
    return {
      ok: true,
      token: signToken({ sub: 'root', email: rootEmail, name: 'Administrator', role: 'admin' }),
      user: { email: rootEmail, name: 'Administrator', role: 'admin' },
    };
  }

  const staff = db.staff.findOne({ email: email });
  if (!staff || staff.active === false) return { ok: false, error: 'Invalid credentials' };
  if (!verifyPassword(password, staff.passwordHash)) return { ok: false, error: 'Invalid credentials' };

  db.staff.update(staff.id, { lastLogin: new Date().toISOString() });
  return {
    ok: true,
    token: signToken({ sub: staff.id, email: staff.email, name: staff.name, role: staff.role || 'staff' }),
    user: { email: staff.email, name: staff.name, role: staff.role || 'staff' },
  };
}

/* ── Middleware ── */
function adminAuth(req, res, next) {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : (req.query.token || '');
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Unauthorized — please log in again' });
  req.admin = payload;
  next();
}

function requireRole() {
  const roles = Array.prototype.slice.call(arguments);
  return function (req, res, next) {
    if (!req.admin) return res.status(401).json({ error: 'Unauthorized' });
    if (req.admin.role === 'admin') return next();
    if (roles.indexOf(req.admin.role) === -1) {
      return res.status(403).json({ error: 'Forbidden — insufficient permissions' });
    }
    next();
  };
}

module.exports = { adminAuth, requireRole, login, signToken, verifyToken, hashPassword, verifyPassword };
