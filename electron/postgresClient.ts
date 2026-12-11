import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Resolve the path to the Supabase Root CA certificate.
 *
 * In packaged macOS builds, the certificate is bundled into the app resources
 * and located via process.resourcesPath. In development, it lives in the
 * project's certs/ directory.
 */
function getCertificatePath(): string {
  // Packaged macOS build: resources/certs/prod-ca-2021.crt
  const resourcesPath = (process as any).resourcesPath;
  if (resourcesPath) {
    const packagedCertPath = path.join(resourcesPath, 'certs', 'prod-ca-2021.crt');
    if (fs.existsSync(packagedCertPath)) {
      return packagedCertPath;
    }
  }

  // Development mode: project-relative certs/prod-ca-2021.crt
  const devCertPath = path.join(__dirname, '..', 'certs', 'prod-ca-2021.crt');
  if (fs.existsSync(devCertPath)) {
    return devCertPath;
  }

  // Fallback: current working directory
  const cwdCertPath = path.join(process.cwd(), 'certs', 'prod-ca-2021.crt');
  if (fs.existsSync(cwdCertPath)) {
    return cwdCertPath;
  }

  throw new Error(
    '[postgresClient] CA certificate not found. Expected certs/prod-ca-2021.crt in resources, project, or cwd.'
  );
}

/**
 * Remove SSL-related query parameters from a PostgreSQL connection string so
 * they cannot override the strict TLS configuration enforced by this module.
 * This prevents sslmode=disable or similar parameters from disabling TLS.
 */
function cleanConnectionString(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    const sslParams = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl'];
    for (const param of sslParams) {
      url.searchParams.delete(param);
    }
    return url.toString();
  } catch {
    // If the connection string is not a valid URL, return it unchanged.
    // The pg library will handle parsing errors at connection time.
    return connectionString;
  }
}

/**
 * Create a pg.Client configured for the Timesheet database with strict TLS
 * verification using the Supabase Root CA certificate.
 *
 * @param connectionString - Optional override; defaults to TIMESHEET_DB_URL env var.
 * @returns A configured (but not yet connected) pg.Client instance.
 */
export function createTimesheetClient(connectionString?: string): Client {
  const dbUrl = connectionString || process.env.TIMESHEET_DB_URL;
  if (!dbUrl) {
    throw new Error('[postgresClient] TIMESHEET_DB_URL is not configured');
  }

  const cleanUrl = cleanConnectionString(dbUrl);
  const certPath = getCertificatePath();
  const caCert = fs.readFileSync(certPath);

  return new Client({
    connectionString: cleanUrl,
    ssl: {
      rejectUnauthorized: true,
      ca: caCert,
    },
  });
}

/**
 * Execute a query against the Timesheet database using strict TLS.
 * The client is automatically connected and ended.
 *
 * @param connectionString - Optional override; defaults to TIMESHEET_DB_URL env var.
 * @param query - SQL query string.
 * @param params - Optional query parameters.
 * @returns Query result rows.
 */
export async function queryTimesheet<T = any>(
  connectionString: string | undefined,
  query: string,
  params?: any[]
): Promise<T[]> {
  const client = createTimesheetClient(connectionString);
  try {
    await client.connect();
    const res = await client.query(query, params);
    return res.rows as T[];
  } finally {
    await client.end().catch(() => {});
  }
}