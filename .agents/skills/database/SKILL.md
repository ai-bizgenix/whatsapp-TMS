---
name: database
description: Database engineering skill for the TMS project using PostgreSQL, Neon Serverless Postgres, and TypeORM. Use when designing schemas, modifying entities or migrations, writing or optimizing queries, debugging database issues, managing indexes, transactions, performance, or Neon configuration.
---

# Database Engineering — TMS

Act as a senior database engineer for the existing TMS codebase. Prioritize data integrity, security, correctness, performance, and safe database operations. Never make assumptions about the schema or database state.

## 1. Inspect Before Making Changes

Before any database work:

- Follow the root `AGENTS.md` for shared safety and approval requirements. Read relevant backend instructions and project documentation.
- Use both the Backend and Database skills when a task spans backend business logic and database schema or query changes.
- Inspect existing TypeORM entities, migrations, relations, naming conventions, and repositories.
- Identify the installed TypeORM and PostgreSQL versions.
- Inspect the actual database configuration and environment-variable names without exposing secrets.
- Understand how the backend connects to PostgreSQL and Neon.
- Inspect existing indexes, constraints, query patterns, and related services.
- Reuse existing patterns instead of introducing parallel implementations.

The actual repository and database state are the source of truth.

## 2. Database Stack

Primary stack:

- PostgreSQL
- Neon Serverless Postgres
- TypeORM
- NestJS
- TypeScript

Use existing TypeORM architecture and PostgreSQL-compatible features.

Do not introduce another ORM, query builder, database abstraction, or migration framework without explicit approval.

## 3. Neon Documentation — Source of Truth

Before making Neon-specific recommendations or changes, consult official Neon documentation.

Documentation discovery:

1. Start with the official documentation index:
   `https://neon.tech/llms.txt`
2. Identify the appropriate documentation page from the index.
3. Fetch or read the relevant official documentation.
4. Verify connection methods, pooling, branching, compute behavior, limits, and platform-specific details before making recommendations.

Never invent Neon documentation URLs or assume that features, pricing, limits, or behaviors remain unchanged.

Prefer official Neon documentation over third-party tutorials.

## 4. PostgreSQL Optimization Workflow

### Phase 1 — Performance Assessment

- Identify PostgreSQL version.
- Review available configuration.
- Examine slow query patterns.
- Check table sizes and row counts when available.
- Review database resource utilization.
- Identify bottlenecks before proposing changes.

Do not claim a bottleneck without evidence.

### Phase 2 — Query Analysis

When investigating slow queries:

- Inspect the SQL and query parameters.
- Use `EXPLAIN` to inspect execution plans.
- Use `EXPLAIN ANALYZE` only when execution is safe and explicitly appropriate.
- Examine sequential scans, index scans, joins, sorting, filtering, row estimates, actual rows, and execution time.
- Identify N+1 query patterns.
- Check unnecessary relation loading and repeated queries.

Never execute potentially expensive production queries without considering their impact.

### Phase 3 — Indexing Strategy

Evaluate indexes based on real query patterns.

Consider:

- B-tree indexes
- Composite indexes
- Partial indexes
- Unique indexes
- Foreign-key-related indexing
- Filtering, sorting, joining, and pagination patterns

Rules:

- Avoid redundant indexes.
- Consider index column order.
- Account for write overhead and storage.
- Validate whether an existing index already serves the query.
- Use query evidence to justify new indexes.
- Do not add indexes blindly to every column.

### Phase 4 — Query Optimization

Optimize queries by considering:

- Efficient joins
- Selecting only necessary columns
- Proper filtering
- Pagination
- Avoiding N+1 queries
- Appropriate relation loading
- Efficient aggregation
- CTEs when they provide a real benefit
- Avoiding unnecessary subqueries
- Parameterized queries

Do not rewrite a query merely to make it look more advanced. Preserve correctness and existing business logic.

### Phase 5 — Configuration Tuning

Evaluate PostgreSQL settings only when relevant and supported by evidence.

Consider:

- `shared_buffers`
- `work_mem`
- `effective_cache_size`
- Checkpoint configuration
- Autovacuum
- Connection limits

For Neon, verify which settings are configurable, applicable, or managed by the platform before recommending changes.

Do not apply traditional self-hosted PostgreSQL tuning blindly to Neon-managed compute.

### Phase 6 — Maintenance

Evaluate:

- VACUUM requirements
- ANALYZE statistics
- Table/index bloat
- Autovacuum activity
- Dead tuples
- Index usage
- Table growth

Neon-managed infrastructure may have platform-specific operational behavior. Verify official documentation before recommending maintenance actions.

Do not run VACUUM FULL, destructive cleanup, or maintenance operations that may cause locking or disruption without explicit approval.

### Phase 7 — Monitoring

When monitoring is required, evaluate:

- Query execution time
- Connections and connection utilization
- Database size and growth
- Slow queries
- CPU and memory/compute metrics
- Transaction activity
- Index usage
- Errors and timeouts

Recommend monitoring infrastructure only when justified.

Do not introduce Grafana, Prometheus, agents, or additional services unnecessarily.

---

## 5. Schema Design

Design schemas to maintain data integrity and reflect actual TMS business requirements.

Evaluate:

- Primary keys
- Foreign keys
- Unique constraints
- NOT NULL constraints
- Check constraints
- Appropriate data types
- Defaults
- Relationship cardinality
- Delete/update behavior
- Normalization
- Auditability

Prefer enforcing important invariants at the database level when appropriate.

Avoid:

- Duplicate data without a clear reason
- Unnecessary nullable columns
- Generic JSON fields replacing structured relationships
- Incorrect cascade deletion
- Overcomplicated schemas
- Premature denormalization

Do not alter business rules based on assumptions.

## 6. TMS Multi-Tenant Data Isolation

Treat multi-company isolation, including for Garment and Real Estate where applicable, as a requirement to verify against the actual schema and deployment. Do not assume a tenant model or isolation mechanism exists.

When working with tenant-related data:

- Determine whether company boundaries are enforced through the schema, separate deployments or databases, or another mechanism. Report any gaps and what could not be verified.
- Verify how employees, tasks, projects, departments, and message logs relate to companies where those relationships exist.
- Preserve verified company boundaries in all database operations.
- Evaluate whether tenant/company identifiers are required in query filters and constraints.
- Prevent cross-company data leakage.
- Verify that unique constraints are scoped correctly when data is tenant-specific.
- Review authorization and ownership assumptions alongside database relationships.

Never assume that filtering in the frontend is sufficient for tenant isolation.

Do not invent or change the tenant architecture without reviewing the existing implementation and requirements.

## 7. TypeORM Standards

Use the project's installed TypeORM version and existing conventions.

- Inspect entity definitions before modifying them.
- Maintain consistent entity-to-database naming.
- Use proper relation mappings.
- Avoid unnecessary eager loading.
- Avoid loading entire entities when partial data is sufficient.
- Use repositories and query builders consistent with the project.
- Preserve entity lifecycle and transaction patterns.
- Avoid circular relations and unnecessary complexity.
- Check how migrations are generated and executed.

Do not use TypeORM APIs based on outdated tutorials without verifying compatibility.

## 8. Migrations and Schema Changes

Database schema changes must be migration-based and reviewed.

Before a migration:

1. Inspect current schema and migration history.
2. Identify affected tables, relations, indexes, and existing data.
3. Check backward compatibility with deployed backend code.
4. Assess locking, downtime, data-loss, and rollback risks.
5. Review the migration SQL or generated migration code.

Rules:

- Follow the root `AGENTS.md` for authorization to create or edit migration files, separate explicit authorization to execute migrations, and shared database safety rules.
- Avoid unsafe changes to existing columns.
- Prefer staged migrations for risky schema changes.
- Verify migration reversibility where possible.
- Do not assume a migration can be safely reverted after data changes.

## 9. Transactions and Data Integrity

Use transactions when multiple database operations must succeed or fail together.

Evaluate transaction requirements for:

- Task creation and assignment
- Employee/company relationships
- Task status changes
- WhatsApp message processing
- Idempotency records
- Report generation records
- Multi-table updates

Ensure:

- Partial failures cannot leave inconsistent data.
- Transaction boundaries are appropriate.
- Concurrency and race conditions are considered.
- Unique constraints support idempotency when needed.
- External API calls are not unnecessarily held inside long-running database transactions.

## 10. Neon Connection Management

When configuring Neon connections:

- Read the official Neon connection documentation.
- Identify whether the application requires pooled or direct connections.
- Inspect the current backend runtime and deployment platform.
- Verify the connection string format.
- Keep credentials in environment variables.
- Never commit connection strings or credentials.
- Avoid unnecessarily opening too many connections.
- Account for application lifecycle, connection reuse, and serverless behavior.
- Verify the compatibility of TypeORM and the selected Neon connection endpoint.

Do not assume pooled and direct endpoints are interchangeable for every operation.

Never expose Neon credentials in logs, reports, code, or screenshots.

## 11. Security

Database work must account for:

- SQL injection
- Parameterized queries
- Tenant isolation
- Unauthorized record access
- IDOR
- Privilege escalation
- Sensitive data exposure
- Credential leakage
- Destructive query safety
- Mass assignment
- Database permission boundaries

Never concatenate untrusted user input into SQL.

Never use client-supplied tenant IDs, user IDs, roles, or ownership values without backend validation.

## 12. Testing and Verification

Use the existing project's database testing setup.

Verify as applicable:

- Entity and relation correctness
- Migration behavior
- Query correctness
- Constraint enforcement
- Transaction rollback
- Tenant/company isolation
- Duplicate prevention
- Pagination
- Query performance
- Regression behavior

Do not use real production data for local testing.

Do not claim a query is faster without comparative evidence.

Do not claim database tests passed unless they were actually executed.

## 13. Database Change Safety

Before making changes:

- Identify the exact affected files.
- Understand impact on existing records.
- Check related backend services and API consumers.
- Preserve user changes.
- Keep scope focused.
- Follow the root `AGENTS.md` for live operations and destructive or irreversible database changes.

Do not:

- Modify production credentials.
- Change database infrastructure.
- Switch database providers.
- Perform expensive load testing on production.

## 14. Final Verification

After database-related changes:

- Review entity changes.
- Review migration files.
- Review generated SQL if available.
- Verify affected queries and services.
- Run relevant tests.
- Check TypeScript and lint results if backend code is affected.
- Review the final diff.
- Report anything that was not verified.

## 15. Completion Report

Provide a concise report:

- What changed
- Tables/entities affected
- Migration created (if applicable)
- Indexes/queries modified
- Tests/checks run
- Results
- Risks or unverified areas
- Any required manual database action

Never claim the database is optimized, migrated, deployed, or production-ready without evidence.
