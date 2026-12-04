import { createPostgresClient } from '../dist/electron/postgresClient.js';

const date = '2000-01-01';
const timesheetChecks = [
  ["SELECT id FROM time_entries WHERE false AND date = $1 AND status NOT IN ('draft', 'rejected')", [date]],
  ['SELECT id FROM daily_submissions WHERE false AND date = $1', [date]],
];

function isTlsFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return code.startsWith('ERR_TLS_')
    || code.startsWith('ERR_SSL_')
    || [
      'CERT_HAS_EXPIRED',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_GET_ISSUER_CERT',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    ].includes(code);
}

function getUrlFormatStatus(connectionString) {
  try {
    const url = new URL(connectionString);
    return ['postgres:', 'postgresql:'].includes(url.protocol) && Boolean(url.hostname)
      ? 'valid'
      : 'invalid';
  } catch {
    return 'invalid';
  }
}

function isPostgresSqlState(error) {
  return typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code);
}

function getFailureCategory(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (error?.message === 'Database connection URL is invalid.'
    || error?.message === 'Database connection URL must use PostgreSQL.') {
    return 'invalid_url_format';
  }
  if (error?.message === 'Insecure PostgreSQL TLS options are not allowed.') {
    return 'insecure_tls_option_rejected';
  }
  if (isTlsFailure(error)) return 'tls_certificate_or_hostname';
  if (code === 'ENOENT') return 'tls_material_unavailable';
  if (['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL'].includes(code)) return 'dns_resolution';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code)) return 'connection_timeout';
  if (['EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return 'network_unreachable';
  if (['ECONNRESET', 'EPIPE'].includes(code)) return 'connection_reset';
  if (isPostgresSqlState(error) && code.startsWith('28')) return 'postgres_authentication';
  if (isPostgresSqlState(error)) return 'postgres_server_error';
  return 'connection_error';
}

function getTlsStatus(error) {
  if (isTlsFailure(error) || error?.message === 'Insecure PostgreSQL TLS options are not allowed.') {
    return 'failed';
  }
  return isPostgresSqlState(error) ? 'successful' : 'not verified';
}

async function checkTimesheetOnly() {
  const connectionString = process.env.TIMESHEET_DB_URL;
  if (!connectionString) {
    console.log('Basic PostgreSQL URL-format check: missing');
    console.log('Connection: failed');
    console.log('TLS: not verified');
    console.log('Expected tables: not verified');
    console.log('Failure category: missing_configuration');
    return false;
  }

  const urlFormat = getUrlFormatStatus(connectionString);
  console.log(`Basic PostgreSQL URL-format check: ${urlFormat}`);
  if (urlFormat !== 'valid') {
    console.log('Connection: failed');
    console.log('TLS: not verified');
    console.log('Expected tables: not verified');
    console.log('Failure category: invalid_url_format');
    return false;
  }

  let client;
  try {
    client = createPostgresClient(connectionString);
    await client.connect();
    console.log('Connection: successful');
    console.log('TLS: successful');
  } catch (error) {
    console.log('Connection: failed');
    console.log(`TLS: ${getTlsStatus(error)}`);
    console.log('Expected tables: not verified');
    console.log(`Failure category: ${getFailureCategory(error)}`);
    if (client) {
      try { await client.end(); } catch {}
    }
    return false;
  }

  let missing = false;
  let unverified = false;
  try {
    for (const [query, values = []] of timesheetChecks) {
      try {
        await client.query(query, values);
      } catch (error) {
        if (error?.code === '42P01') {
          missing = true;
        } else {
          unverified = true;
        }
      }
    }
  } finally {
    try { await client.end(); } catch {}
  }

  const tables = missing ? 'missing' : unverified ? 'not verified' : 'present';
  console.log(`Expected tables: ${tables}`);
  if (missing) {
    console.log('Failure category: expected_table_missing');
  } else if (unverified) {
    console.log('Failure category: table_query_or_permission_error');
  }
  return tables === 'present';
}

async function checkDatabase(name, envName, checks) {
  const connectionString = process.env[envName];
  if (!connectionString) {
    console.error(`${name} database check: missing configuration`);
    return false;
  }

  let client;
  try {
    client = createPostgresClient(connectionString);
    await client.connect();
    for (const [query, values = []] of checks) {
      await client.query(query, values);
    }
    console.log(`${name} database TLS and read-only query check: PASS`);
    return true;
  } catch {
    console.error(`${name} database TLS and read-only query check: FAIL`);
    return false;
  } finally {
    if (client) {
      try { await client.end(); } catch {}
    }
  }
}

if (process.argv.includes('--timesheet-only')) {
  if (!await checkTimesheetOnly()) process.exitCode = 1;
} else {
  const timesheetOk = await checkDatabase('Timesheet', 'TIMESHEET_DB_URL', [
    ['SELECT employee_code FROM employees WHERE false'],
    ...timesheetChecks,
  ]);

  const lmsOk = await checkDatabase('LMS', 'LMS_DATABASE_URL', [
    ["SELECT leave_type, start_date, end_date FROM leaves WHERE false AND start_date <= $1 AND end_date >= $1 AND status = 'Approved'", [date]],
    ["SELECT permission_type, permission_date FROM permissions WHERE false AND permission_date = $1 AND status = 'Approved'", [date]],
  ]);

  if (!timesheetOk || !lmsOk) process.exitCode = 1;
}
