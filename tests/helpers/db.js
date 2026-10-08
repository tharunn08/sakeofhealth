/**
 * Test database helper. Only ever runs against a database whose name ends in
 * _test / _dev / _local (assertDisposableDatabase) — it wipes the B2B tables.
 */
const db = require('../../src/db/connection.js');
const migrate = require('../../src/db/migrate.js');

const TEST_DB = {
  DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
  DB_PORT: process.env.TEST_DB_PORT || '3306',
  DB_USER: process.env.TEST_DB_USER || 'root',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD || '',
  DB_NAME: process.env.TEST_DB_NAME || 'sakeofhealth_test',
};

function useTestDatabase() {
  Object.assign(process.env, TEST_DB, { NODE_ENV: 'test' });
}

async function resetDatabase() {
  useTestDatabase();
  db.assertDisposableDatabase('test database reset');
  await db.withConnection(async function (conn) {
    const [tables] = await conn.raw.query("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'b2b\\_%'");
    await conn.raw.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const row of tables) await conn.raw.query('DROP TABLE IF EXISTS `' + row.t + '`');
    await conn.raw.query('SET FOREIGN_KEY_CHECKS = 1');
  });
  await migrate.up();
}

/** A syntactically valid GSTIN (correct check digit) for a state code + PAN. */
function gstin(stateCode, pan, entity) {
  const { gstinCheckDigit } = require('../../src/modules/b2b/lib/validate.js');
  const first14 = stateCode + pan + (entity || '1') + 'Z';
  return first14 + gstinCheckDigit(first14);
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

module.exports = { TEST_DB, useTestDatabase, resetDatabase, gstin, PNG, PDF, db };
