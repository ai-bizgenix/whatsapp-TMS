# TMS baseline and ledger cutover

The active migration [CreateTmsBaseline1795055400036](../backend/src/database/migration/1795055400036-CreateTmsBaseline.ts) initializes a fresh `public` schema. The [archived chain](../backend/archive/migrations) records how earlier databases reached this shape. The audit sources and local PostgreSQL replay describe the repository schema. The production catalog, ledger and grants still need independent verification.

## Schema inventory

### Phase 2 forward migration and development seed

Migration `1795055400037` adds nullable `tasks.shop_id` and a company-qualified
foreign key to `subcategories`. It populates the shop only where the task's
existing department has an explicit parent. Departmentless and central tasks
keep an unknown shop. Shop filtering uses the company/shop task index.

From `backend`, point the existing migration configuration and expected Neon
hostname at the approved development database, then run:

```powershell
npm.cmd run migration:status
npm.cmd run migration:run
$devAdmin = Get-Credential -UserName 'admin1@tms.com' -Message 'Enter the approved development seed password'
$env:NODE_ENV = 'development'
$env:TMS_DEV_ADMIN_PASSWORD = $devAdmin.GetNetworkCredential().Password
try { npm.cmd run seed } finally { Remove-Item Env:TMS_DEV_ADMIN_PASSWORD }
```

The seed checks the approved development project, branch and database. It
creates AN without shops, PSA and PDC under Paras Saree Art, and the initial
Admin membership in both companies. It preserves existing passwords and
departments and stops on conflicting organization or Admin records.

On the task API, `shopId` accepts a shop UUID or null. Omit it to derive a shop
from the selected department. A common department can be used with an explicit
shop. `GET /api/tasks?shopId=<uuid>` filters within the authenticated company.

TMS has no TypeORM entity metadata. SQL defines the application schema, and TypeORM maintains `public.migrations` separately from the baseline. Application startup keeps schema synchronization and automatic migrations disabled. [Connection options](../backend/src/database/connection-options.ts)

| Area | Application tables |
| --- | --- |
| Identity and organization | `users`, `companies`, `company_memberships`, `employees`, `departments`, `employee_departments`, `supervisor_departments`, `subcategories`, `revoked_web_sessions` |
| Tasks, outcomes and reports | `tasks`, `task_assignments`, `task_assignment_history`, `task_progress_updates`, `task_reminder_deliveries`, `daily_report_snapshots` |
| Assistance | `assistance_conversations`, `assistance_messages`, `assistance_notifications` |
| WhatsApp | `whatsapp_messages`, `whatsapp_dashboard_events`, `whatsapp_dashboard_sessions` |

The baseline's 21 application tables include UUID defaults, the stored generated shop parent key, 21 primary keys, 50 foreign keys, 22 unique constraints, 70 check constraints, and 93 indexes, including 43 constraint-backed indexes. The nine enums are `application_role`, `work_status`, `task_origin`, `progress_kind`, `wa_direction`, `wa_kind`, `wa_state`, `wa_delivery_status`, and `reminder_kind`. TypeORM manages the migration ledger's own ID sequence.

The baseline keeps `public.provision_company` with `SECURITY DEFINER` and `search_path = pg_catalog`. It verifies the provisioning actor and active Owner credentials before atomically creating the company, initial membership, and departments. The transaction-local `tms.user_id` value is part of that provisioning contract. PUBLIC execution is revoked. The normal runtime role requires an explicit execute grant. Task history uses `public.reject_task_assignment_history_mutation()` and the always-enabled `task_assignment_history_append_only` trigger to reject updates, deletes, and truncation.

Fresh objects belong to the authorized bootstrap role. Existing owners, ACLs, default privileges, and roles remain in place during ledger reconciliation. Fresh installations provision the runtime login and review its grants separately, including the database `TEMP` privilege for multi-company Assistance inbox pagination. The historical migrations contain no business seed rows. The development seed remains an explicit, destination-restricted operation.

### Task workflow migrations

- Migration 0039 creates `public.task_comments` with company-qualified task and author membership references. The runtime role needs `SELECT` and `INSERT` on the table. [CreateTaskComments1795055400039](../backend/src/database/migration/1795055400039-CreateTaskComments.ts)
- Migration 0040 normalizes old pending task and assignment rows and limits `public.work_status` to `IN_PROGRESS` and `COMPLETED`. Assignment creation supplies its initial status and timestamp explicitly. Historical start events keep their IDs, sources, and timestamps under the internal `IN_PROGRESS` event label. [RemoveLegacyTaskStatuses1795055400040](../backend/src/database/migration/1795055400040-RemoveLegacyTaskStatuses.ts)
- Migration 0041 retires an open Supervisor assignment when recorded forwarding provenance links it to a current recipient assignment. It preserves the roster history and recalculates the parent completion from remaining assignments. [RetireForwardingSourceAssignments1795055400041](../backend/src/database/migration/1795055400041-RetireForwardingSourceAssignments.ts)

The status and handoff migrations acquire exclusive locks on tasks and
assignments. Field updates preserve existing record timestamps, apart from the
start times reconstructed for pending records, assignment retirement times, and
completion times derived during rollup. Reversal requires a reviewed recovery
that preserves comments, history, and work recorded after rollout.

From `backend`, use the active chain with a fresh disposable local cluster to
verify a populated upgrade and empty-schema initialization:

```powershell
node -r ts-node/register/transpile-only test/run-task-progress.integration.cjs --disposable
```

### Task review deployment

The task review release requires both active migrations through 0048. Migration
0047 creates hierarchy items, frozen Supervisor reports, append-only review
events, and request idempotency records. Migration 0048 enables direct Admin
review and releases verifiable open work using existing assignment and receipt
evidence. Review the ledger with `migration:status` on the approved target.
Apply pending active migrations through the existing migration procedure with
separate authorization before enabling the workflow. Application startup leaves
migration execution disabled. Plan for the table locks taken by the progress
constraint and review-route changes. [0047 hierarchy schema](../backend/src/database/migration/1795055400047-CreateTaskHierarchyReview.ts) · [0048 direct review](../backend/src/database/migration/1795055400048-EnableDirectTaskHierarchyReview.ts)

When the runtime login differs from the migration owner, verify its ordinary
table grants before routing traffic. It needs `SELECT`, `INSERT`, and `UPDATE`
on `public.task_hierarchy_items`, and `SELECT` and `INSERT` on
`public.supervisor_task_reports`, `public.task_hierarchy_events`, and
`public.task_hierarchy_requests`. Preserve existing task, receipt, and photo
grants. [Migration registry](../backend/src/database/neon-cli.ts)

## Archived schema changes

The table records migration intent for incident review and recovery. These steps are historical and outside the active registry.

| Migration | Schema or data change |
| --- | --- |
| 0001 CreateTypes | Introduced nine application enums. |
| 0002 CreateUsers | Added accounts, auth version, normalized email, and verified phone constraints. |
| 0003 CreateCompanies | Added companies, unique WhatsApp prefixes, and timezone checks. |
| 0004 CreateDepartments | Added companies' departments and case-insensitive department name uniqueness. |
| 0005 CreateEmployees | Added company-scoped employees and the original primary department reference. |
| 0006 CreateCompanyMemberships | Added company roles and same-company employee membership. |
| 0007 CreateTasks | Added task records, lifecycle and provenance checks, and task indexes. |
| 0008 CreateTaskAssignments | Added assignments with composite actor, employee and task references and active-assignment uniqueness. |
| 0009 CreateDailyReportSnapshots | Added versioned daily snapshots with per-company date and revision uniqueness. |
| 0010 CreateWhatsappMessages | Added the WhatsApp ledger and inbound/outbound deduplication, reminder, and delivery references. |
| 0011 LinkTaskOriginMessage | Linked tasks to their original same-company WhatsApp messages. |
| 0012 CreateTaskProgressUpdates | Added progress records, request deduplication, and assignment evidence. |
| 0013 CreateTaskReminderDeliveries | Added the per-assignment daily delivery reservation ledger. |
| 0014 AddTenantPolicies | Installed the initial company and account policies and the restricted provisioning function. |
| 0015 AddTaskAssignedBy | Added the assigner field and backfilled it from Admin task creators. |
| 0016 CreateRevokedWebSessions | Added session-token fingerprint revocation and expiry indexing. |
| 0017 AddSupervisorDepartments | Added the Supervisor enum value, department mappings, and deferred role consistency support. |
| 0018 AddWebCompletionPhotos | Added validated photo bytes and media type fields to progress records. |
| 0019 CreateTaskAssistance | Added assistance conversations, messages, and unread notifications. |
| 0020 AddOrganizationStructure | Added shared team accounts, location placement, and the original employee location junction. |
| 0021 AddTaskDepartments | Added task department placement and its indexes. |
| 0022 AddTaskHistory | Added assignment history, derived original assigners where assignment evidence identified one actor, and backfilled legacy assignment and removal events. |
| 0023 AddIncompleteTaskOutcome | Added the Incomplete enum value, reason, and optional photo support. |
| 0024 AddOrganizationSubcategories | Added organization subcategories and marked legacy garment companies for single-location placement. |
| 0025 ExpandEmployeeDepartmentAssignments | Expanded roster uniqueness and foreign keys through generated placement keys. |
| 0026 ScopeDepartmentNamesToSubcategory | Scoped common and subcategory department uniqueness with `NULLS NOT DISTINCT`. |
| 0027 ConsolidateEmployeeDepartmentAssignments | Moved existing primary department links into the roster junction and removed the superseded employee column. A consistency check rejected incompatible historical placement data. |
| 0028 RemoveOrganizationLocations | Required location data to be retired before replacing location-dependent constraints, renaming the roster junction, and removing the empty location structure. |
| 0029 AddTaskPriority | Added a nullable priority field with an allowed-value check. |
| 0030 AddTaskReferenceId | Generated permanent, unique references for existing tasks and made the field required. Reconciliation preserves those generated IDs. |
| 0031 CreateWhatsappDashboardSessions | Added durable sender sessions and processing events with their keys, shape checks, and expiry indexes. |
| 0032 RenameOrganizationSubcategories | Established `subcategories`, optional shop codes, eligible company parents, and reserved prefix rules. |
| 0033 StartPendingTaskAssignments | Started then-pending active assignments and updated affected pending tasks, preserving parent `updated_at` for historical reports. |
| 0034 RemoveDevelopmentRowLevelSecurity | Removed policies and both table flags only on the reviewed legacy Dev endpoint. |
| 0035 RemoveRowLevelSecurity | Defined the standard transition removing reviewed policies and flags, replacing the provisioning body while preserving its authorization and ACL, and adding the append-only history guard. |

The fresh baseline creates the final schema directly. The historical backfills operated on records that existed at their migration step. A new database has no records to transform.

## Existing database cutover

1. Obtain explicit authorization for the exact target and planned mutations. Independently confirm the Neon project `old-feather-68970890`, branch `production`, database `neondb`, and direct endpoint in the Neon Console or control plane. Match the configured hostname to that endpoint, require certificate-verified TLS, and verify the connected database and migration login. Validate the runtime login separately. Keep connection strings out of logs and backups. [Neon direct connections](https://neon.com/docs/connect/connection-pooling)
2. In a read-only transaction, inspect `public` and export the ordered legacy migration ledger rows with their IDs, timestamps, and names to independently durable storage. Verify that export and a recovery backup covering business data before scheduling cutover. Record the existing owners and ACLs separately. Review the database's restore and rollback plan.
3. Compare the existing catalog with an independently initialized fresh baseline on the same PostgreSQL major version. Run `npm run migration:verify` against each separately verified endpoint to capture the structural fingerprint and ordered ledger. The fingerprint compares table columns by name, so databases that applied the priority and reference ID migrations in different orders can qualify without rewriting their tables. It also compares column types, defaults, generated values and nullability, constraints, indexes, enums, routines, triggers, sequence definitions, views, and extensions, and checks for policies and table flags. Review ownership, privileges, and default privileges using the actual deployment's roles. PostgreSQL versions can render equivalent structures differently, including PostgreSQL 18's named `NOT NULL` constraints.
4. Resolve all parity differences before recording the baseline. A target that still has the old policies, the old provisioning function body, or lacks append-only protection needs a separately reviewed and authorized transition using the archived `0035` behavior. A target missing earlier data transformations needs its historical data checked and reconciled separately. Keep existing rows and IDs. The fresh baseline's DDL is for an empty database.
5. During the authorized cutover, stop application writes and other schema or migration activity. Use the [reconciliation routine](../backend/src/database/baseline-reconciliation.ts) through separately approved deployment tooling in a single transaction. It compares the verified schema fingerprint and the saved ledger evidence with the locked current state. Once they match, it replaces the old ledger entries with one baseline record. Preserve the ledger table, its ID sequence, and every business object and row. A mismatch calls for a rollback and investigation.
6. Before accepting application traffic, confirm the single baseline ledger row, unchanged expected ownership and ACLs, zero public policies and flags, normal tenant-access checks, history append-only protection, and successful provisioning. Retain the verified ledger export. If recovery is needed after commit, restore ledger metadata only after checking it still matches the deployed release and database schema. Recover schema or data through the approved backup plan.

Live PostgreSQL state and any role grants specific to production remain unverified. The CLI provides read-only verification and fresh initialization. Ledger writes for reconciliation are limited to the separately authorized routine.

Generate both fingerprints with the same revision of the verifier. PostgreSQL
18 table renames can leave legacy generated `NOT NULL` constraint names. The
fingerprint compares those constraints by definition and validation state.
