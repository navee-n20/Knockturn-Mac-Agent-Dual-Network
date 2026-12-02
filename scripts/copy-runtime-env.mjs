import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = path.join(projectRoot, '.env');
const destinationDirectory = path.join(projectRoot, 'dist');
const destinationPath = path.join(destinationDirectory, '.env');
const serverOnlyKey = key => /(?:DATABASE|SERVICE_ROLE_KEY|SERVICE_KEY|(?:^|_)PASS(?:WORD)?$)/i.test(key)
  || /(?:^|_)DB(?:_|$)/i.test(key)
  || /^(?:PG|POSTGRES)/i.test(key)
  || /^DATABASE_/i.test(key);

if (!fs.existsSync(sourcePath)) {
  throw new Error('The public runtime configuration file is missing.');
}

const parsed = dotenv.parse(fs.readFileSync(sourcePath));
const safeEntries = Object.entries(parsed).filter(([key]) => !serverOnlyKey(key));
fs.mkdirSync(destinationDirectory, { recursive: true });
fs.writeFileSync(
  destinationPath,
  safeEntries.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n',
  { mode: 0o600 },
);
console.log(`Wrote ${safeEntries.length} non-server runtime settings.`);
