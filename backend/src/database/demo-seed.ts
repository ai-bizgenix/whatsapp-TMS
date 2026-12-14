import { DataSource, type EntityManager } from 'typeorm';
import { hashPassword, verifyPassword } from '../modules/auth/credentials';
import { databaseOptions, DatabaseSafetyError } from './connection-options';
import { connectionErrorMessage } from './connection-errors';
import { verifyNeonRunner } from './connection-verification';
import { readMigrationLedger } from './baseline-reconciliation';
import { AddTaskShop1795055400037 } from './migration/1795055400037-AddTaskShop';

const adminEmail = 'admin1@tms.com';
const organizations = [
  { code: 'AN', name: 'Paras Real Estate', shops: false },
  { code: 'PARAS SAREE ART', name: 'Paras Saree Art', shops: true },
];

export async function seedDevelopment(
  manager: Pick<EntityManager, 'query'>,
  env: { NODE_ENV?: string; TMS_DEV_ADMIN_PASSWORD?: string },
) {
  if (env.NODE_ENV !== 'development' || !env.TMS_DEV_ADMIN_PASSWORD) {
    throw new DatabaseSafetyError(
      'The seed requires development mode and TMS_DEV_ADMIN_PASSWORD.',
    );
  }
  const password = env.TMS_DEV_ADMIN_PASSWORD;
  const history = await readMigrationLedger(manager);
  if (!history.some(({ name }) => name === AddTaskShop1795055400037.name)) {
    throw new DatabaseSafetyError(
      'Apply the task shop migration before seeding.',
    );
  }
  await manager.query(
    'LOCK TABLE public.companies, public.subcategories IN SHARE ROW EXCLUSIVE MODE',
  );
  const companyIds: string[] = [];
  for (const { code, name, shops } of organizations) {
    await manager.query(
      `INSERT INTO public.companies (name, whatsapp_prefix, timezone, allows_subcategories)
       VALUES ($1, $2, 'Asia/Kolkata', $3) ON CONFLICT (whatsapp_prefix) DO NOTHING`,
      [name, code, shops],
    );
    const rows: { id: string; valid: boolean }[] = await manager.query(
      `SELECT id, (name = $1 AND whatsapp_prefix = $2 AND allows_subcategories = $3 AND is_active) AS valid
       FROM public.companies WHERE lower(btrim(name)) = lower($1) OR whatsapp_prefix = $2`,
      [name, code, shops],
    );
    if (rows.length !== 1 || !rows[0].valid) {
      throw new DatabaseSafetyError(
        'An existing company conflicts with the development seed.',
      );
    }
    companyIds.push(rows[0].id);
  }
  const sareeArt = companyIds[1];
  await manager.query(
    `INSERT INTO public.subcategories (company_id, name, code)
     SELECT $1::uuid, code, code FROM unnest($2::varchar[]) AS codes(code)
     ON CONFLICT (code) DO NOTHING`,
    [sareeArt, ['PSA', 'PDC']],
  );
  const shops: { code: string; company_id: string }[] = await manager.query(
    `SELECT code, company_id FROM public.subcategories
     WHERE company_id = $1 OR code IN ('PSA', 'PDC') ORDER BY code`,
    [sareeArt],
  );
  if (
    shops.length !== 2 ||
    shops[0].code !== 'PDC' ||
    shops[1].code !== 'PSA' ||
    shops.some((shop) => shop.company_id !== sareeArt)
  ) {
    throw new DatabaseSafetyError(
      'An existing shop conflicts with the development seed.',
    );
  }
  const verifier = await hashPassword(password);
  await manager.query(
    `INSERT INTO public.users (email, display_name, password_hash, role)
     VALUES ($1, 'Admin 1', $2, 'ADMIN') ON CONFLICT (email) DO NOTHING`,
    [adminEmail, verifier],
  );
  const [admin] = await manager.query(
    'SELECT id, role, is_active, password_hash FROM public.users WHERE email = $1 FOR SHARE',
    [adminEmail],
  );
  if (
    !admin?.is_active ||
    admin.role !== 'ADMIN' ||
    !(await verifyPassword(password, admin.password_hash))
  ) {
    throw new DatabaseSafetyError(
      'The existing Admin account does not match the requested development seed.',
    );
  }
  await manager.query(
    `INSERT INTO public.company_memberships (company_id, user_id, role)
     SELECT company_id, $1, 'ADMIN' FROM unnest($2::uuid[]) company_id
     ON CONFLICT (company_id, user_id) DO NOTHING`,
    [admin.id, companyIds],
  );
  const [{ count }] = await manager.query(
    `SELECT count(*)::int AS count FROM public.company_memberships
     WHERE user_id = $1 AND company_id = ANY($2::uuid[]) AND role = 'ADMIN' AND is_active`,
    [admin.id, companyIds],
  );
  if (count !== companyIds.length) {
    throw new DatabaseSafetyError(
      'An existing Admin membership conflicts with the development seed.',
    );
  }
}

async function main() {
  await import('dotenv/config');
  const env = process.env;
  if (env.NODE_ENV !== 'development') {
    throw new DatabaseSafetyError(
      'The seed is available in development mode only.',
    );
  }
  const options = databaseOptions({
    ...env,
    DATABASE_URL: env.DATABASE_MIGRATION_URL || env.DATABASE_URL,
  });
  if (!options.url || new URL(options.url).pathname !== '/tms_fresh') {
    throw new DatabaseSafetyError(
      'Select the approved Neon development database.',
    );
  }
  const db = new DataSource(options);
  try {
    await db.initialize();
    const runner = db.createQueryRunner();
    try {
      await verifyNeonRunner(runner, new URL(options.url));
      const [identity] = await runner.query(`
        SELECT current_setting('neon.project_id', true) AS project,
               current_setting('neon.branch_id', true) AS branch`);
      if (
        identity.project !== 'old-feather-68970890' ||
        identity.branch !== 'br-winter-mode-bibxx3xo'
      ) {
        throw new DatabaseSafetyError(
          'The connected branch is outside the approved development target.',
        );
      }
      await runner.manager.transaction((manager) =>
        seedDevelopment(manager, env),
      );
      console.log(
        'Verified development companies, shops, and Admin memberships.',
      );
    } finally {
      await runner.release();
    }
  } finally {
    if (db.isInitialized) await db.destroy();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(connectionErrorMessage(error));
    process.exitCode = 1;
  });
}
