'use strict';

const { randomUUID } = require('node:crypto');
const { getTableColumns, sql } = require('drizzle-orm');
const { db } = require('../db');
const { users } = require('../db/schema');

// Drizzle includes every mapped user column in its INSERT, even when the
// value is DEFAULT. Resolve those columns without reading any student rows.
const profileColumns = sql.join(Object.values(getTableColumns(users)), sql`, `);
const schemaCheck = sql`select ${profileColumns} from ${users} limit 0`;

function checkRegistrationStorage() {
  return db.execute(schemaCheck);
}

function postgresState(error) {
  const code = error?.cause?.code ?? error?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

function reportRegistrationStorageError(stage, error, reference = randomUUID()) {
  // Drizzle and Postgres error messages can include the submitted profile.
  console.error('[registration] database operation failed', { stage, reference, postgresState: postgresState(error) });
  return reference;
}

function registrationStorageUnavailable(res, stage, error) {
  const reference = reportRegistrationStorageError(stage, error);
  return res.status(503).json({
    error: 'Pendaftaran sementara belum dapat diproses. Hubungi admin SALUT Taiwan dengan kode laporan ' + reference + '.',
    code: 'REGISTRATION_STORAGE_UNAVAILABLE',
    reference,
  });
}

module.exports = { checkRegistrationStorage, postgresState, reportRegistrationStorageError, registrationStorageUnavailable };
