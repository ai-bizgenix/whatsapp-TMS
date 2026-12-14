import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(backend, '.env');
if (existsSync(target)) {
  console.log(
    'Existing backend/.env preserved. Compare it with .env.example for new settings.',
  );
} else {
  const template = readFileSync(resolve(backend, '.env.example'), 'utf8');
  writeFileSync(
    target,
    template.replace(
      'REPLACE_WITH_A_FRESH_RANDOM_SECRET',
      randomBytes(48).toString('hex'),
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    'Created private backend/.env with a generated signing secret; add the runtime database connection URL.',
  );
}
const frontendTarget = resolve(backend, '../frontend/.env.local');
if (!existsSync(frontendTarget)) {
  writeFileSync(
    frontendTarget,
    readFileSync(resolve(backend, '../frontend/.env.example'), 'utf8'),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    'Created frontend/.env.local pointing to the local API; no database credentials are used there.',
  );
} else console.log('Existing frontend/.env.local preserved.');
