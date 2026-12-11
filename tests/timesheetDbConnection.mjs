import { createTimesheetClient } from '../dist/electron/postgresClient.js';
import dotenv from 'dotenv';
import path from 'path';

const { test } = await import('node:test');
import assert from 'node:assert';

// Load .env from project root (development mode)
dotenv.config({ path: path.join(process.cwd(), '.env') });

test('Timesheet DB connection - strict TLS with Session Pooler', async (t) => {
  const dbUrl = process.env.TIMESHEET_DB_URL;
  assert.ok(dbUrl, 'TIMESHEET_DB_URL must be configured in .env');

  // Verify the connection targets the Session Pooler hostname
  // without printing the full URL or any credentials
  assert.ok(
    dbUrl.includes('aws-0-ap-northeast-1.pooler.supabase.com'),
    'TIMESHEET_DB_URL must point to aws-0-ap-northeast-1.pooler.supabase.com'
  );

  // createTimesheetClient enforces rejectUnauthorized: true and loads the CA cert
  const client = createTimesheetClient(dbUrl);
  try {
    await client.connect();
    const result = await client.query('SELECT 1 AS test_value');
    assert.strictEqual(result.rows.length, 1, 'SELECT 1 should return exactly one row');
    assert.strictEqual(result.rows[0].test_value, 1, 'SELECT 1 should return value 1');
  } finally {
    // Always close the client, even if the test fails
    await client.end().catch(() => {});
  }
});