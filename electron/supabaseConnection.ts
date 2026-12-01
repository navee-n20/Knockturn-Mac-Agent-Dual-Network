export const OFFICE_SUPABASE_URL = 'http://192.168.1.254:8000';
export const EXTERNAL_SUPABASE_URL = 'https://supabase.time88.in:8443';

const PROBE_TIMEOUT_MS = 2500;

let activeSupabaseUrl = EXTERNAL_SUPABASE_URL;
let selectionInProgress: Promise<string> | null = null;
let lastSelectionAt = 0;

export async function isSupabaseEndpointReachable(
  baseUrl: string,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    await fetch(`${baseUrl.replace(/\/$/, '')}/rest/v1/`, {
      method: 'HEAD',
      signal: controller.signal,
      cache: 'no-store',
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export function selectSupabaseEndpoint(): Promise<string> {
  if (selectionInProgress) return selectionInProgress;

  selectionInProgress = (async () => {
    if (await isSupabaseEndpointReachable(OFFICE_SUPABASE_URL)) {
      activeSupabaseUrl = OFFICE_SUPABASE_URL;
    } else if (await isSupabaseEndpointReachable(EXTERNAL_SUPABASE_URL)) {
      activeSupabaseUrl = EXTERNAL_SUPABASE_URL;
    }

    lastSelectionAt = Date.now();
    console.log(`[SupabaseConnection] Selected ${activeSupabaseUrl === OFFICE_SUPABASE_URL ? 'office LAN' : 'external HTTPS'} endpoint`);
    return activeSupabaseUrl;
  })();

  return selectionInProgress.finally(() => {
    selectionInProgress = null;
  });
}

export function getActiveSupabaseUrl(): string {
  return activeSupabaseUrl;
}

export function getLastEndpointSelectionAt(): number {
  return lastSelectionAt;
}