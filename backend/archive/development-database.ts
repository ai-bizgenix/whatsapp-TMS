type CatalogQuery = {
  query(
    sql: string,
    parameters?: unknown[],
  ): Promise<Record<string, unknown>[]>;
};

export const developmentRlsMigrationName =
  'RemoveDevelopmentRowLevelSecurity1795055400034';

export function isDevelopmentRlsTarget(target: URL): boolean {
  return (
    process.env.NODE_ENV === 'development' &&
    target.hostname ===
      'ep-withered-glade-bidis6qo.c-5.ap-southeast-1.aws.neon.tech' &&
    target.port === '5432' &&
    target.pathname === '/neondb' &&
    target.username === 'neondb_owner'
  );
}

export async function publicRowLevelSecurityCleared(
  runner: CatalogQuery,
): Promise<boolean> {
  const [row] = await runner.query(`SELECT NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public' AND relation.relkind IN ('r', 'p', 'f')
      AND (
        relation.relrowsecurity OR relation.relforcerowsecurity OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_policy AS policy WHERE policy.polrelid = relation.oid
        )
      )
  ) AS clean`);
  return row?.clean === true;
}

