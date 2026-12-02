import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { AuthorizationError, type DeviceIdentity } from './verificationRules.ts';

export { AuthorizationError, authorizeEmployeeTarget, validDate } from './verificationRules.ts';
export type { DeviceIdentity } from './verificationRules.ts';

let applicationClient: ReturnType<typeof createClient> | null = null;

function getApplicationClient() {
  const url = Deno.env.get('APPLICATION_SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('APPLICATION_SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) {
    throw new AuthorizationError('Application authorization is not configured.', 503);
  }

  if (!applicationClient) {
    applicationClient = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return applicationClient;
}

function bearerToken(request: Request) {
  const authorization = request.headers.get('authorization') || '';
  return authorization.replace(/^Bearer\s+/i, '').trim();
}

async function hashToken(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function authorizeDevice(request: Request): Promise<DeviceIdentity> {
  const token = bearerToken(request);
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    throw new AuthorizationError('Registered device authorization is required.', 401);
  }

  const service = getApplicationClient();
  const tokenHash = await hashToken(token);
  const { data: device, error: deviceError } = await service
    .from('mac_agent_devices')
    .select('employee_id')
    .eq('token_hash', tokenHash)
    .returns<{ employee_id: string }[]>()
    .maybeSingle();

  if (deviceError) {
    throw new AuthorizationError('Unable to verify registered device authorization.', 503);
  }
  if (!device?.employee_id) {
    throw new AuthorizationError('Registered device authorization was rejected.', 401);
  }

  const { data: employee, error: employeeError } = await service
    .from('employees')
    .select('id, employee_code, role')
    .eq('id', device.employee_id)
    .returns<{ id: string; employee_code: string; role: string | null }[]>()
    .maybeSingle();

  if (employeeError) {
    throw new AuthorizationError('Unable to verify employee authorization.', 503);
  }
  if (!employee?.employee_code) {
    throw new AuthorizationError('Registered device employee was not found.', 401);
  }

  return {
    employeeId: employee.id,
    employeeCode: employee.employee_code,
    role: employee.role || '',
  };
}

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

export async function requirePost(request: Request) {
  if (request.method === 'OPTIONS') return jsonResponse({ ok: true });
  if (request.method !== 'POST') return jsonResponse({ error: 'POST required.' }, 405);
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > 65_536) return jsonResponse({ error: 'Request is too large.' }, 413);
  if (new TextEncoder().encode(await request.clone().text()).length > 65_536) {
    return jsonResponse({ error: 'Request is too large.' }, 413);
  }
  return null;
}

export function errorResponse(error: unknown) {
  if (error instanceof AuthorizationError) {
    return jsonResponse({ error: error.message }, error.status);
  }
  return jsonResponse({ error: 'Verification service is temporarily unavailable.' }, 503);
}
