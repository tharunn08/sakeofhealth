/**
 * B2B module configuration — everything comes from environment variables.
 */
const os = require('os');
const path = require('path');

function enabled() {
  return String(process.env.B2B_ENABLED || 'false').toLowerCase() === 'true';
}

/**
 * Private storage for uploaded KYC documents and import files. Deliberately
 * OUTSIDE the repository and outside the web root: files here are never
 * served statically and survive every GitHub redeploy.
 */
function privateDir() {
  return process.env.B2B_PRIVATE_DIR
    ? path.resolve(process.env.B2B_PRIVATE_DIR)
    : path.join(os.homedir(), 'sakeofhealth-private');
}

function tokenSecret() {
  const s = process.env.B2B_JWT_SECRET || process.env.JWT_SECRET;
  if (s) return s;
  if (process.env.ADMIN_JWT_SECRET) return process.env.ADMIN_JWT_SECRET + ':b2b-portal';
  if (process.env.NODE_ENV === 'production') throw new Error('B2B_JWT_SECRET is not set');
  return 'dev-insecure-b2b-secret-change-me';   // local development and tests only
}

function hasStrongSecret() {
  const s = process.env.B2B_JWT_SECRET || process.env.JWT_SECRET || process.env.ADMIN_JWT_SECRET || '';
  return s.length >= 24;
}

module.exports = {
  enabled, privateDir, tokenSecret, hasStrongSecret,
  sessionHours: () => Number(process.env.B2B_SESSION_HOURS || 72),
  maxUploadBytes: () => Number(process.env.B2B_MAX_UPLOAD_MB || 5) * 1024 * 1024,
  maxImportBytes: () => Number(process.env.B2B_MAX_IMPORT_MB || 15) * 1024 * 1024,
  autoMigrate: () => String(process.env.DB_AUTO_MIGRATE || 'false').toLowerCase() === 'true',
  siteUrl: () => (process.env.PUBLIC_SITE_URL || process.env.SITE_URL || '').replace(/\/$/, ''),
  appVersion: () => { try { return require('../../../package.json').version; } catch (e) { return '0'; } },
};
