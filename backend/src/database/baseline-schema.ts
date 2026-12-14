import { createHash } from 'node:crypto';
import type { QueryRunner } from 'typeorm';
import { DatabaseSafetyError } from './connection-options';

type CatalogRunner = Pick<QueryRunner, 'query'>;

const schemaCatalog = `
  WITH schema_oid AS (
    SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = 'public'
  ), relations AS (
    SELECT r.* FROM pg_catalog.pg_class r
    WHERE r.relnamespace IN (SELECT oid FROM schema_oid)
      AND r.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'c')
      AND r.oid IS DISTINCT FROM pg_catalog.to_regclass('public.migrations')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d WHERE r.relkind = 'S'
          AND d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = r.oid
          AND d.refclassid = 'pg_catalog.pg_class'::regclass
          AND d.refobjid = pg_catalog.to_regclass('public.migrations')
          AND d.deptype IN ('a', 'i')
      )
  ), routines AS (
    SELECT * FROM pg_catalog.pg_proc WHERE pronamespace IN (SELECT oid FROM schema_oid)
  ), types AS (
    SELECT * FROM pg_catalog.pg_type
    WHERE typnamespace IN (SELECT oid FROM schema_oid)
      AND (typtype IN ('d', 'e', 'r', 'm') OR typrelid IN (
        SELECT oid FROM relations WHERE relkind = 'c'
      ) OR typtype = 'b' AND typelem = 0)
  ), extensions AS (
    SELECT * FROM pg_catalog.pg_extension WHERE extnamespace IN (SELECT oid FROM schema_oid)
  )
`;

export async function hasPublicSchemaObjects(runner: CatalogRunner) {
  const [row] = await runner.query(`${schemaCatalog}
    SELECT EXISTS (
      SELECT FROM relations UNION ALL SELECT FROM routines
      UNION ALL SELECT FROM types UNION ALL SELECT FROM extensions
      UNION ALL SELECT FROM pg_catalog.pg_event_trigger
    ) AS populated`);
  if (typeof row?.populated !== 'boolean') {
    throw new DatabaseSafetyError(
      'Could not verify whether the public schema is empty.',
    );
  }
  return row.populated;
}

/** Compare named table columns. Deployment-specific ACLs and ownership are reviewed separately. */
export async function schemaFingerprint(
  runner: CatalogRunner,
  { requireNullableTaskDueDate = false } = {},
) {
  const [security] = await runner.query(`${schemaCatalog}
    SELECT NOT EXISTS (
      SELECT FROM pg_catalog.pg_class r WHERE r.relnamespace IN (SELECT oid FROM schema_oid)
        AND (r.relrowsecurity OR r.relforcerowsecurity
          OR EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = r.oid))
    ) AND NOT EXISTS (
      SELECT FROM routines p
      WHERE p.prokind IN ('f', 'p')
        AND p.proname IN ('provision_company', 'reject_task_assignment_history_mutation')
        AND EXISTS (
          SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        )
    ) AS ready`);
  if (security?.ready !== true) {
    throw new DatabaseSafetyError(
      'Existing policies, row security flags, or public execution of protected functions block reconciliation.',
    );
  }
  const objects: { kind: string; object: string; definition: string }[] =
    await runner.query(`${schemaCatalog}, objects AS (
    SELECT 'relation' AS kind, r.relname::text AS object,
      pg_catalog.jsonb_build_array(
        r.relkind, r.relpersistence, r.relreplident, r.reloptions,
        CASE WHEN r.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(r.oid) END,
        CASE WHEN r.relkind = 'p' THEN pg_catalog.pg_get_partkeydef(r.oid) END,
        CASE WHEN r.relispartition THEN pg_catalog.pg_get_expr(r.relpartbound, r.oid) END
      ) AS definition
    FROM relations r
    UNION ALL
    SELECT 'column', r.relname || '.' || a.attname, pg_catalog.jsonb_build_array(
      CASE WHEN r.relkind NOT IN ('r', 'p', 'f')
        THEN row_number() OVER (PARTITION BY r.oid ORDER BY a.attnum) END,
      pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull,
      a.attidentity, a.attgenerated, pg_catalog.pg_get_expr(d.adbin, d.adrelid),
      n.nspname, col.collname
    ) FROM relations r JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = r.oid AND d.adnum = a.attnum
    LEFT JOIN pg_catalog.pg_collation col ON col.oid = a.attcollation
    LEFT JOIN pg_catalog.pg_namespace n ON n.oid = col.collnamespace
    WHERE a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    -- PostgreSQL 18 retains old generated NOT NULL names when a table is renamed.
    SELECT 'constraint', COALESCE(r.relname, t.typname) || '.' ||
      CASE WHEN c.contype = 'n' THEN pg_catalog.pg_get_constraintdef(c.oid)
        ELSE c.conname::text END,
      pg_catalog.jsonb_build_array(pg_catalog.pg_get_constraintdef(c.oid), c.convalidated)
    FROM pg_catalog.pg_constraint c LEFT JOIN relations r ON r.oid = c.conrelid
    LEFT JOIN types t ON t.oid = c.contypid
    WHERE r.oid IS NOT NULL OR t.oid IS NOT NULL
    UNION ALL
    SELECT 'index', c.relname, pg_catalog.jsonb_build_array(
      pg_catalog.pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisready, i.indisclustered
    ) FROM pg_catalog.pg_index i JOIN relations r ON r.oid = i.indrelid
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    UNION ALL
    SELECT 'enum', t.typname, pg_catalog.jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)
    FROM types t JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid GROUP BY t.typname
    UNION ALL
    SELECT 'type', t.typname, pg_catalog.jsonb_build_array(
      t.typtype, t.typnotnull, t.typdefault,
      CASE WHEN t.typbasetype <> 0 THEN pg_catalog.format_type(t.typbasetype, t.typtypmod) END
    ) FROM types t
    UNION ALL
    SELECT 'sequence', r.relname, pg_catalog.jsonb_build_array(
      pg_catalog.format_type(s.seqtypid, -1), s.seqstart, s.seqincrement, s.seqmax, s.seqmin,
      s.seqcache, s.seqcycle, owner.relname, a.attname
    ) FROM relations r JOIN pg_catalog.pg_sequence s ON s.seqrelid = r.oid
    LEFT JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_class'::regclass
      AND d.objid = r.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.deptype IN ('a', 'i')
    LEFT JOIN relations owner ON owner.oid = d.refobjid
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = owner.oid AND a.attnum = d.refobjsubid
    UNION ALL
    SELECT 'routine', p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
      pg_catalog.to_jsonb(pg_catalog.pg_get_functiondef(p.oid))
    FROM routines p WHERE p.prokind IN ('f', 'p', 'w')
    UNION ALL
    SELECT 'aggregate', p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
      pg_catalog.to_jsonb(p.prokind)
    FROM routines p WHERE p.prokind = 'a'
    UNION ALL
    SELECT 'trigger', r.relname || '.' || t.tgname,
      pg_catalog.jsonb_build_array(pg_catalog.pg_get_triggerdef(t.oid), t.tgenabled)
    FROM pg_catalog.pg_trigger t JOIN relations r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal
    UNION ALL
    SELECT 'event trigger', e.evtname, pg_catalog.jsonb_build_array(
      e.evtevent, e.evtfoid::regprocedure::text, e.evtenabled, e.evttags
    ) FROM pg_catalog.pg_event_trigger e
    UNION ALL
    SELECT 'extension', e.extname, pg_catalog.to_jsonb(e.extversion) FROM extensions e
  ) SELECT kind, object, definition::text FROM objects
    ORDER BY kind COLLATE "C", object COLLATE "C", definition::text COLLATE "C"`);
  if (requireNullableTaskDueDate) {
    const dueDate = objects.find(
      ({ kind, object }) => kind === 'column' && object === 'tasks.due_at',
    );
    const [, type, notNull, , , columnDefault]: unknown[] = dueDate
      ? JSON.parse(dueDate.definition)
      : [];
    // For the base timestamp type, attnotnull = false is equivalent to is_nullable = YES.
    if (
      type !== 'timestamp with time zone' ||
      notNull !== false ||
      columnDefault !== null
    ) {
      throw new DatabaseSafetyError(
        'Migration 0038 requires public.tasks.due_at to be a nullable timestamp with time zone with no default.',
      );
    }
  }
  return createHash('sha256').update(JSON.stringify(objects)).digest('hex');
}
