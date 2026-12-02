import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  authorizeDevice,
  errorResponse,
  jsonResponse,
  requirePost,
} from '../_shared/deviceAuthorization.ts';
import { authorizeEmployeeTarget, dateOnly, leavePriority, validDate } from '../_shared/verificationRules.ts';

type SupabaseClient = ReturnType<typeof createClient>;
type LeaveRow = { leave_type: string | null; start_date: string | null; end_date: string | null };
type PermissionRow = { permission_type: string | null; permission_date: string | null };

let lmsClient: SupabaseClient | null = null;

function getLmsClient() {
  const url = Deno.env.get('LMS_DATABASE_URL');
  const serviceRoleKey = Deno.env.get('LMS_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) {
    throw new Error('LMS service is not configured.');
  }

  if (!lmsClient) {
    lmsClient = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return lmsClient;
}

async function checkLeave(employeeCode: string, date: string) {
  const client = getLmsClient();
  const { data: leaves, error: leaveError } = await client
    .from('leaves')
    .select('leave_type, start_date, end_date')
    .eq('user_id', employeeCode)
    .lte('start_date', date)
    .gte('end_date', date)
    .eq('status', 'Approved')
    .returns<LeaveRow[]>();

  if (leaveError) throw new Error('Leave verification failed.');

  const orderedLeaves = (leaves || []).slice().sort((left, right) =>
    leavePriority(left.leave_type || '') - leavePriority(right.leave_type || '')
  );
  if (orderedLeaves.length) {
    const row = orderedLeaves[0];
    return {
      isOnLeave: true,
      verificationAvailable: true,
      reason: `Approved Leave (${row.leave_type})`,
      leaveType: row.leave_type,
      startDate: dateOnly(row.start_date, date),
      endDate: dateOnly(row.end_date, date),
    };
  }

  const { data: permissions, error: permissionError } = await client
    .from('permissions')
    .select('permission_type, permission_date')
    .eq('user_id', employeeCode)
    .eq('permission_date', date)
    .eq('status', 'Approved')
    .limit(1)
    .returns<PermissionRow[]>();
  if (permissionError) throw new Error('Permission verification failed.');

  if (permissions?.length) {
    const row = permissions[0];
    const permissionDate = dateOnly(row.permission_date, date);
    return {
      isOnLeave: true,
      verificationAvailable: true,
      reason: `Approved Permission (${row.permission_type})`,
      leaveType: 'Permission',
      startDate: permissionDate,
      endDate: permissionDate,
    };
  }

  return {
    isOnLeave: false,
    verificationAvailable: true,
    reason: null,
    leaveType: null,
    startDate: null,
    endDate: null,
  };
}

Deno.serve(async request => {
  const methodResponse = await requirePost(request);
  if (methodResponse) return methodResponse;

  try {
    const identity = await authorizeDevice(request);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid JSON body.' }, 400);
    if (!validDate(body.date)) return jsonResponse({ error: 'A valid date is required.' }, 400);

    const employeeCode = authorizeEmployeeTarget(identity, body.employee_code);
    return jsonResponse(await checkLeave(employeeCode, body.date));
  } catch (error) {
    console.error('[lms-verify] Request failed.');
    return errorResponse(error);
  }
});
