import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';

export function createPostgresClient(connectionString: string): pg.Client {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('Database connection URL is invalid.');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw new Error('Database connection URL must use PostgreSQL.');
  }

  const host = url.hostname;
  const sslOptions: tls.ConnectionOptions = {
    rejectUnauthorized: true,
    checkServerIdentity: (_servername, certificate) => tls.checkServerIdentity(host, certificate),
  };

  const caPath = url.searchParams.get('sslrootcert');
  if (caPath) {
    sslOptions.ca = fs.readFileSync(caPath);
    url.searchParams.delete('sslrootcert');
  }
  const certPath = url.searchParams.get('sslcert');
  if (certPath) {
    sslOptions.cert = fs.readFileSync(certPath);
    url.searchParams.delete('sslcert');
  }
  const keyPath = url.searchParams.get('sslkey');
  if (keyPath) {
    sslOptions.key = fs.readFileSync(keyPath);
    url.searchParams.delete('sslkey');
  }

  const passphrase = url.searchParams.get('sslpassword');
  if (passphrase) {
    sslOptions.passphrase = passphrase;
    url.searchParams.delete('sslpassword');
  }

  if (url.searchParams.has('ssl')) {
    const sslMode = url.searchParams.get('ssl')?.toLowerCase();
    if (sslMode === 'no-verify' || sslMode === 'false' || sslMode === '0') {
      throw new Error('Insecure PostgreSQL TLS options are not allowed.');
    }
    url.searchParams.delete('ssl');
  }
  url.searchParams.delete('sslmode');
  url.searchParams.delete('uselibpqcompat');

  const connectionHost = net.isIP(host) ? undefined : host;
  if (connectionHost) sslOptions.servername = connectionHost;

  return new pg.Client({
    connectionString: url.toString(),
    ssl: sslOptions,
  });
}
