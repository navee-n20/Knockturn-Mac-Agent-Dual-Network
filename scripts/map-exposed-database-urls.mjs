import fs from 'node:fs';

const groupSources = [
  { label: 'A', files: ['check-supabase.cjs', 'run-migration.cjs'] },
  { label: 'B', files: ['test-db.js'] },
  { label: 'C', files: ['supabase/.temp/pooler-url'] },
];

const allowedSecretNames = new Set([
  'TIMESHEET_DB_URL',
  'LMS_DATABASE_URL',
  'STAGING_TIMESHEET_DB_URL',
  'STAGING_LMS_DATABASE_URL',
]);

function extractUrl(text) {
  const match = text.match(/(?:postgres|postgresql):\/\/[^\s"'`<>]+/i);
  return (match?.[0] ?? text.trim()).replace(/[),;]+$/, '');
}

function parseIdentity(rawValue) {
  let url;
  try {
    url = new URL(rawValue.trim());
  } catch {
    return null;
  }

  const isPostgresUrl = ['postgres:', 'postgresql:'].includes(url.protocol);
  const isSupabaseProjectUrl = url.protocol === 'https:' && url.hostname.endsWith('.supabase.co');
  if (!isPostgresUrl && !isSupabaseProjectUrl) return null;
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const directProject = url.hostname.match(/^db\.([^.]+)\.supabase\.co$/i);
  const poolerProject = username.match(/^[^.]+\.([a-z0-9]+)$/i);
  const apiProject = url.hostname.match(/^([^.]+)\.supabase\.co$/i);
  const project = directProject?.[1] ?? poolerProject?.[1] ?? apiProject?.[1] ?? url.hostname.toLowerCase();
  const role = username.split('.')[0];

  return {
    project: project.toLowerCase(),
    credential: `${project}\0${role}\0${password}`,
  };
}

function loadGroups() {
  const groups = [];
  const groupByProject = new Map();
  const groupByCredential = new Map();

  for (const definition of groupSources) {
    const identities = definition.files.map(file => {
      const identity = parseIdentity(extractUrl(fs.readFileSync(file, 'utf8')));
      if (!identity) throw new Error('Group URL is invalid');
      return identity;
    });

    if (identities.some(identity => identity.project !== identities[0].project)) {
      throw new Error('Group sources disagree');
    }

    const project = identities[0].project;
    if (groupByProject.has(project)) {
      throw new Error('Group definitions overlap');
    }

    const group = { label: definition.label, project };
    groups.push(group);
    groupByProject.set(project, group);
    for (const identity of identities) {
      groupByCredential.set(identity.credential, group);
    }
  }

  return { groups, groupByProject, groupByCredential };
}

try {
  const secretNames = process.argv.slice(2);
  if (secretNames.length === 0 || secretNames.some(name => !allowedSecretNames.has(name))) {
    throw new Error('Invalid secret-name selection');
  }

  const { groupByProject, groupByCredential } = loadGroups();

  for (const secretName of secretNames) {
    const rawValue = process.env[secretName];
    let result = 'NO MATCH — no group';

    if (rawValue) {
      const identity = parseIdentity(rawValue);
      const projectGroup = identity ? groupByProject.get(identity.project) : undefined;
      if (projectGroup) {
        const credentialGroup = groupByCredential.get(identity.credential);
        result = credentialGroup
          ? `MATCH — Group ${credentialGroup.label}`
          : `NO MATCH — Group ${projectGroup.label}`;
      }
    }

    console.log(`${secretName}: ${result}`);
  }
} catch {
  console.error('Mapping failed; no credential values or project identifiers were emitted.');
  process.exitCode = 1;
}
