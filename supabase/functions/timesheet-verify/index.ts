import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  authorizeDevice,
  authorizeEmployeeTarget,
  errorResponse,
  jsonResponse,
  requirePost,
  validDate,
} from '../_shared/deviceAuthorization.ts';

type SupabaseClient = ReturnType<typeof createClient>;

const employeeColumns = ['employee_code', 'emp_code', 'empid'];
const submissionTables = ['daily_plans', 'daily_submissions', 'time_entries'];
const maximumBatchSize = 500;

let timesheetClient: SupabaseClient | null = null;

function getTimesheetClient() {
  const url = Deno.env.get('TIMESHEET_DB_URL');
  const serviceRoleKey = Deno.env.get('TIMESHEET_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) {
    throw new Error('Timesheet service is not configured.');
  }

  if (!timesheetClient) {
    timesheetClient = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return timesheetClient;
}

async function findEmployee(client: SupabaseClient, employeeCode: string) {
  for (const column of employeeColumns) {
    const { data, error } = await client
      .from('employees')
      .select('id')
      .eq(column, employeeCode)
      .limit(1)
      .returns<{ id: string }[]>();

    if (!error && data?.length) {
      return { id: data[0].id as string, column };
    }
  }
  return null;
}

async function countSubmissions(client: SupabaseClient, employeeId: string, date: string) {
  const details: Record<string, number | null> = {};
  const errors: string[] = [];

  for (const table of submissionTables) {
    let query = client
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', employeeId)
      .eq('date', date);

    if (table === 'time_entries') {
      query = query.not('status', 'in', '("draft","rejected")');
    }

    const { count, error } = await query;
    if (error) {
      details[table] = null;
      errors.push(`${table} check failed`);
    } else {
      details[table] = count || 0;
    }
  }

  return {
    details,
    errors,
    submitted: Object.values(details).some(count => typeof count === 'number' && count > 0),
  };
}

async function verifyDailyPlan(employeeCode: string) {
  const client = getTimesheetClient();
  const date = new Date().toISOString().slice(0, 10);
  const employee = await findEmployee(client, employeeCode);
  if (!employee) {
    return {
      configured: true,
      employeeFound: false,
      submitted: false,
      date,
      foundColumn: null,
      details: { employeeId: null },
      errors: ['Employee not found in the Timesheet system.'],
    };
  }

  const result = await countSubmissions(client, employee.id, date);
  return {
    configured: true,
    employeeFound: true,
    submitted: result.submitted,
    date,
    foundColumn: employee.column,
    details: { employeeId: true, ...result.details },
    errors: result.errors,
  };
}

async function checkTimesheetSubmitted(employeeCode: string, date: string) {
  const client = getTimesheetClient();
  const employee = await findEmployee(client, employeeCode);
  if (!employee) return { submitted: true, employeeFound: false };

  const entries = await client
    .from('time_entries')
    .select('id')
    .eq('employee_id', employee.id)
    .eq('date', date)
    .not('status', 'in', '("draft","rejected")');
  if (entries.error) throw new Error('Timesheet submission check failed.');

  const submissions = await client
    .from('daily_submissions')
    .select('id')
    .eq('employee_id', employee.id)
    .eq('date', date);
  if (submissions.error) throw new Error('Daily submission check failed.');

  return {
    submitted: !!entries.data?.length || !!submissions.data?.length,
    employeeFound: true,
  };
}

async function checkBatch(employeeCodes: string[], date: string) {
  const client = getTimesheetClient();
  const { data: employees, error: employeeError } = await client
    .from('employees')
    .select('id, employee_code')
    .in('employee_code', employeeCodes)
    .returns<{ id: string; employee_code: string }[]>();
  if (employeeError) throw new Error('Employee batch lookup failed.');

  const ids = (employees || []).map(employee => employee.id);
  const results: Record<string, boolean> = {};
  for (const employee of employees || []) {
    results[employee.employee_code] = false;
  }
  if (!ids.length) return { results };

  const [entries, submissions] = await Promise.all([
    client
      .from('time_entries')
      .select('employee_id')
      .in('employee_id', ids)
      .eq('date', date)
      .not('status', 'in', '("draft","rejected")')
      .returns<{ employee_id: string }[]>(),
    client
      .from('daily_submissions')
      .select('employee_id')
      .in('employee_id', ids)
      .eq('date', date)
      .returns<{ employee_id: string }[]>(),
  ]);
  if (entries.error || submissions.error) {
    throw new Error('Timesheet batch verification failed.');
  }

  const submittedIds = new Set([
    ...(entries.data || []).map(row => row.employee_id),
    ...(submissions.data || []).map(row => row.employee_id),
  ]);
  for (const employee of employees || []) {
    results[employee.employee_code] = submittedIds.has(employee.id);
  }

  return { results };
}

Deno.serve(async request => {
  const methodResponse = await requirePost(request);
  if (methodResponse) return methodResponse;

  try {
    const identity = await authorizeDevice(request);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid JSON body.' }, 400);

    if (body.operation === 'verify-daily-plan') {
      const employeeCode = authorizeEmployeeTarget(identity, body.employee_code);
      return jsonResponse(await verifyDailyPlan(employeeCode));
    }

    if (body.operation === 'check-submitted') {
      const employeeCode = authorizeEmployeeTarget(identity, body.employee_code);
      if (!validDate(body.date)) return jsonResponse({ error: 'A valid date is required.' }, 400);
      return jsonResponse(await checkTimesheetSubmitted(employeeCode, body.date));
    }

    if (body.operation === 'batch-status') {
      if (!['admin', 'superadmin'].includes(identity.role.toLowerCase())) {
        return jsonResponse({ error: 'Admin authorization is required for batch checks.' }, 403);
      }
      if (!Array.isArray(body.employee_codes)
          || body.employee_codes.length > maximumBatchSize
          || body.employee_codes.some((code: unknown) => typeof code !== 'string' || !code.trim() || code.length > 100)) {
        return jsonResponse({ error: 'Invalid employee code list.' }, 400);
      }
      if (!validDate(body.date)) return jsonResponse({ error: 'A valid date is required.' }, 400);
      return jsonResponse(await checkBatch(body.employee_codes, body.date));
    }

    return jsonResponse({ error: 'Unknown operation.' }, 400);
  } catch (error) {
    console.error('[timesheet-verify] Request failed.');
    return errorResponse(error);
  }
});
