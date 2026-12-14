# TMS Company & Shop Architecture Audit

This historical audit records the legacy Dev schema and migration chain. See the [active baseline and cutover procedure](TMS_MIGRATION_BASELINE.md) for current migration operations.

**Read-only audit · 4 December 2026**

## 1. Executive summary

**Verified.** TMS already has two levels that can represent a company and its shops. `public.companies` is the tenant boundary. `public.subcategories` is the active shop/site table, with a nullable shop code. A department belongs to one company and can have either a single shop parent or no shop parent. The existing model can represent two separate Sales departments and one company-level Account department without creating extra companies or duplicating Account.

**Verified.** The main functional gap is WhatsApp TASK intake. It accepts a company name and a shop name and requires the selected department to belong directly to that shop. It does not resolve `AN`, `PSA` or `PDC` as routing codes. It cannot currently create a TASK for a no-shop company or select a company-level Account department from a shop. Web tasks can use a central department, but tasks store no independent shop context. As a result, a shared Account task cannot record which shop initiated it under the current model.

**Verified.** The confirmed Dev database has **34 applied migrations, no pending migrations, one user row, and zero companies, shops, departments, memberships, employees, tasks or WhatsApp records**. The company/shop seed definition is present in source. Its organization rows are absent from this live snapshot. No organization or task backfill is needed on this observed Dev dataset. Other databases were outside the audit scope.

**Recommendation.** Keep the company UUID as the tenant, preserve department IDs and current workflows, and decide how to represent shared Account applicability and task-origin shop context before choosing schema changes. No employee-to-shop relationship is inferred in this report.

| Evidence label | Meaning |
|---|---|
| **Verified** | Observed live in the read-only Dev snapshot or directly in current source. |
| **Inference** | A consequence of the observed code or schema. |
| **Recommendation** | An option for later approval. |
| **Unknown** | A decision or fact requiring confirmation. |

### Scope and method

The snapshot was captured at **14:40:04 IST on 4 December 2026** from the confirmed Neon Dev database `neondb` on `ep-withered-glade-bidis6qo.c-5.ap-southeast-1.aws.neon.tech`. The audit used the configured `DATABASE_URL`, verified TLS and database identity, then used a `REPEATABLE READ`, `READ ONLY` transaction and rolled it back. Catalog definitions, the migration ledger and aggregate table counts were inspected. User credentials, phone numbers, message bodies and task descriptions were excluded. No other database or provider was contacted.

Backend and frontend findings are from checkout inspection. Existing test sources were reviewed. No migrations, seeds, browser harnesses, servers, tests or live WhatsApp messages were run for this audit. This report is the only repository addition.

## 2. Existing architecture overview

| Approved business structure | Existing representation | Evidence |
|---|---|---|
| Paras Real Estate, company code `AN`, company-level `Account`, `Sales` and `Legal` | One `companies` row with `whatsapp_prefix = 'AN'` and `allows_subcategories = false`. Each direct department can use `subcategory_id = NULL`. The seed specifies the company and capability flag and creates no departments. | [Development seed](../backend/src/database/demo-seed.ts#L12), [company shop eligibility](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L15), [department relation](../backend/archive/migrations/1795055400024-AddOrganizationSubcategories.ts#L30) |
| Paras Saree Arts, one company containing `PSA` and `PDC` | The seed uses display name `Paras Saree Art` and company prefix `PARAS SAREE ART`. It puts both shops under that one company using `subcategories.name` and `subcategories.code`. The approved display name differs in spelling. No production company or shop identity was inferred from names. | [Development seed](../backend/src/database/demo-seed.ts#L12), [shop seed insert](../backend/src/database/demo-seed.ts#L90) |
| `PSA` has `Production` and `Sales`. `PDC` has its own `Sales`. | A department can carry one shop ID in the same company. Separate same-named Sales rows can coexist, each with its own department UUID. | Live `fk_departments_subcategory` and `uq_departments_company_name` in Appendix A. [Department cutover](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L42) |
| One `Account` department shared across PSA and PDC | One central department row with a null parent is representable today. The schema has no relation expressing that the same row is explicitly available to a selected set of shops. Current consumers usually render central departments separately from each shop. | [Organization read model](../backend/src/modules/company/organization.service.ts#L52), [UI organization contract](../frontend/src/app/companies/organization-api.ts#L6) |

**Verified.** `organization_subcategories` was introduced in `1795055400024` and renamed to `subcategories` in `1795055400032`. The earlier independent `organization_locations` layer and its location references were removed in `1795055400028`. Current shop operation uses `subcategories`, including shop display, department grouping and routing code storage. [Subcategory introduction](../backend/archive/migrations/1795055400024-AddOrganizationSubcategories.ts#L15), [Location removal](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L25), [Subcategory rename](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L6)

**Verified.** NestJS services own validation and use parameterized SQL through TypeORM transactions and query runners. Current connection options register no TypeORM entities and disable synchronization and startup migrations. SQL migrations and the live catalog define database structure. The frontend uses Next.js 16.2.2 and React 19.2.4 with typed API projections and company-scoped requests. [Connection options](../backend/src/database/connection-options.ts#L5), [Scoped transactions](../backend/src/modules/core/core.service.ts#L158), [Frontend package](../frontend/package.json#L14)

## 3. Current database structure

The full live column, constraint and index inventory is in [Appendix A](#appendix-a--live-public-schema-catalog). The ordered local-to-live migration comparison is in [Appendix B](#appendix-b--migration-ledger). The catalog contains **22 tables, 206 columns, 50 foreign keys, 22 primary keys, 22 unique constraints, 70 checks, 148 named NOT NULL constraints, 94 indexes, and nine enums**. All inspected constraints are validated. Index counts include indexes supporting primary and unique constraints.

| Domain | Verified structure and active dependency |
|---|---|
| Companies and codes | `companies.id` is the identity. `whatsapp_prefix` is required, unique, constrained to uppercase letters/digits and supported separators, and excludes `PSA` and `PDC`. Company name is not a unique catalog key. The create procedure derives the prefix from the name and preserves it on rename. `allows_subcategories` and generated `subcategory_parent_id` control whether child shops can exist. See `ck_companies_whatsapp_prefix`, `ck_companies_shop_prefix_reserved` and `uq_companies_subcategory_parent_id`. [Company schema](../backend/archive/migrations/1795055400003-CreateCompanies.ts#L7), [Company provisioning](../backend/archive/migrations/1795055400014-AddTenantPolicies.ts#L53), [Company write path](../backend/src/modules/company/company.service.ts#L486) |
| Shop/site representation | `subcategories(id, company_id, name, code)` references an eligible company. `code` is nullable, globally unique for non-null values, constrained to uppercase alphanumerics starting with a letter, and excludes `AN`. Normalized shop names are unique within a company. Company and shop code uniqueness are separate, with reserved exceptions for the known business codes. See `fk_subcategories_enabled_company`, `uq_subcategories_code` and `uq_subcategory_name`. [Shop constraints](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L15) |
| Department hierarchy | `departments.company_id` is required. Optional `subcategory_id` is bound by the same-company composite foreign key. Final index `uq_departments_company_name` is unique on `(company_id, subcategory_id, lower(btrim(name))) NULLS NOT DISTINCT`. This allows Sales in each shop and at most one normalized Account in the central scope of a company. No department code or department-to-many-shops table exists. [Initial shop FK](../backend/archive/migrations/1795055400024-AddOrganizationSubcategories.ts#L30), [Final namespace index](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L42) |
| Accounts, employee assignments, supervisors | `users` holds global identity and role. `company_memberships` is keyed on `(company_id, user_id)` and binds team accounts to a company-local employee. `employee_departments` and `supervisor_departments` use company+department keys, with a supervisor-role membership FK. None of these map users directly to shops. The legacy `employees.department_id` and old employee location table are absent. [Membership DDL](../backend/archive/migrations/1795055400006-CreateCompanyMemberships.ts#L7), [Supervisor DDL](../backend/archive/migrations/1795055400017-AddSupervisorDepartments.ts#L8), [Placement cutover](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L32) |
| Task placement and state | `tasks.company_id` is required and `department_id` is optional and same-company. No `shop_id`, `subcategory_id` or `location_id` exists on tasks. A web task may be unplaced or use a central department. An unplaced task is distinct from a task assigned to a real company-level department. Current shop derivation follows the task department's current parent. The task stores origin, reference, creator and lifecycle. [Task schema](../backend/archive/migrations/1795055400007-CreateTasks.ts#L7), [Department placement](../backend/src/modules/task/task.service.ts#L814), [Location cutover](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L25) |
| Assignments, history and progress | `task_assignments` ties employees and actors to a task and company and holds lifecycle and forwarding metadata. `task_assignment_history` has previous/current department IDs and a department-name snapshot plus previous/new assignee arrays. `task_progress_updates` links current department and assignment evidence, with historical timestamps, completion and photo fields. Neither history nor progress stores an independent shop assignment. Department reparenting can therefore change a current shop label without changing historical rows. [Assignment DDL](../backend/archive/migrations/1795055400008-CreateTaskAssignments.ts#L7), [History DDL](../backend/archive/migrations/1795055400022-AddTaskHistory.ts#L10), [History reads](../backend/src/modules/task/task-history.ts#L145), [Auto-start migration](../backend/archive/migrations/1795055400033-StartPendingTaskAssignments.ts#L4) |
| Assistance, reports, reminders | Three `assistance_*` tables link conversations, messages and notifications through company and task/account keys. `task_reminder_deliveries` stores reminder history by assignment. `daily_report_snapshots` exists and is referenced by WhatsApp ledger DDL. The web daily-summary service reads current and historical tasks, assignments and progress evidence directly. [Assistance DDL](../backend/archive/migrations/1795055400019-CreateTaskAssistance.ts#L6), [Report service](../backend/src/modules/report/report.service.ts#L8), [Daily summaries](../backend/src/modules/report/daily-summary.ts#L49) |
| WhatsApp persistence | `whatsapp_messages` is the inbound/outbound ledger with company-scoped task, employee, actor, snapshot and related-message references, along with provider dedupe keys. `whatsapp_dashboard_sessions` and `whatsapp_dashboard_events` preserve navigation state and replay fences by sender/user rather than tenant membership. No independent shop foreign key exists on these three tables. [Message DDL](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L7), [Dashboard DDL](../backend/archive/migrations/1795055400031-CreateWhatsappDashboardSessions.ts#L6) |
| Platform and Dev safety | `revoked_web_sessions` records signed-session revocations. `migrations` tracks execution. Dev catalog has zero enabled RLS flags, zero forced flags, zero row policies and zero DDL event triggers. `provision_company` remains `SECURITY DEFINER` under `neondb_owner` with public execution revoked. [Revocations](../backend/archive/migrations/1795055400016-CreateRevokedWebSessions.ts#L6), [Development gate](../backend/archive/development-database.ts#L11), [Dev-only migration](../backend/archive/migrations/1795055400034-RemoveDevelopmentRowLevelSecurity.ts#L46) |

## 4. Current backend dependency map

All routes below have the `/api` prefix. Request names are API fields. Responses list the fields that matter to this audit and the related workflow fields to preserve. Source references point to the current validation and persistence paths. [API prefix](../backend/src/create-app.ts#L96)

### Identity, companies, organization and employees

| Endpoint | Current request and response | Hierarchy dependency and change risk |
|---|---|---|
| `POST /auth/login`, `GET /auth/session` | Login accepts `email` and `password` and returns `{message,data}` with access token and session profile. Session accepts bearer and optional `X-Company-Id` and returns the authorized profile, including membership tuples and company-local employee ID where applicable. | `users`, `revoked_web_sessions`, `company_memberships`, `companies`, `employees` and active `supervisor_departments` form the authorization boundary. Preserve company as the authenticated tenant and shop as optional business context. [Controller](../backend/src/modules/auth/auth.controller.ts#L12), [Scope checks](../backend/src/modules/core/core.service.ts#L113), [Profile](../backend/src/modules/core/core.service.ts#L240), [Login](../backend/src/modules/core/core.service.ts#L298) |
| `POST /auth/logout`, `POST /auth/change-password` | Logout revokes the bearer session and returns 204. Password change accepts current and new values and returns `{success:true}`. | Authentication contracts have no shop field. Keep revocation, password version checks and company membership authorization unchanged. [Controller](../backend/src/modules/auth/auth.controller.ts#L31), [Credential writes](../backend/src/modules/core/core.service.ts#L347) |
| `GET /companies`, `GET /companies/:companyId` | List returns authorized company rows. Admin view includes full company summaries. Team view returns minimal approved active company rows. Detail uses the company UUID and owner scope and returns `{id,name,description,status,whatsappPrefix,departments}`. | `departments` is a flat distinct name summary. Two Sales department IDs may collapse into one label here. Preserve this projection for old cards/search and use structured organization options for ID-based selection. [Controller](../backend/src/modules/company/company.controller.ts#L13), [Projection](../backend/src/modules/company/company.service.ts#L82), [List](../backend/src/modules/company/company.service.ts#L180) |
| `POST /companies`, `PATCH /companies/:companyId` | Draft `{name,description,status,departments?:string[]}`. Create uses `provision_company` to generate prefix, create the first membership and add supplied central department names. Update returns the company projection and preserves its prefix. Omitted department input preserves current central rows. | Legacy department write reconciles only null-parent rows, deactivating omitted central names when the payload is provided. It does not call the organization endpoint's mapped-employee/supervisor deactivation guard. A flat payload must not become a shop or shared-department write. [Controller](../backend/src/modules/company/company.controller.ts#L23), [Company update](../backend/src/modules/company/company.service.ts#L124), [Provisioning](../backend/src/modules/company/company.service.ts#L486) |
| `GET /owners`, `GET /owners/:ownerId` | List and detail return owner identity/contact status and authorized `companies:[{id,name}]`. Detail adds edit permission flags. | Uses company memberships and their overlap. Keep ownership at company level. [Controller](../backend/src/modules/company/company.controller.ts#L46), [Owner scope](../backend/src/modules/company/company.service.ts#L218) |
| `POST /owners`, `PATCH /owners/:ownerId` | Create takes `{name,email,password,whatsappNumber,companyIds}` and returns owner plus companies. Edit takes `{name,email,whatsappNumber?,companyIds?}` and returns `{reauthenticate}`. | Creates or edits company memberships with existing authorization and self-edit restrictions. PSA/PDC must never become membership entries. [Controller](../backend/src/modules/company/company.controller.ts#L66), [Owner writes](../backend/src/modules/company/company.service.ts#L408) |
| `GET /companies/:companyId/organization` | UUID plus optional `scope=tasks`. Returns `{allowsSubcategories,subcategories:[{id,name,code,departments:[{id,name,active}]}],uncategorizedDepartments:[{id,name,active}]}`. Task mode applies department visibility to the current membership or supervisor. | `subcategories` and `departments` project each department at most once. Add a deliberate shared-scope projection if approved. Cloning Account in both old nested arrays would change existing tree semantics and client counts. [Controller](../backend/src/modules/company/organization.controller.ts#L14), [Organization read](../backend/src/modules/company/organization.service.ts#L52) |
| `POST /companies/:companyId/organization/subcategories`, `PATCH /companies/:companyId/organization/subcategories/:subcategoryId` | Accept a display `name` and return `{id,name,code}`. Create defaults code to null. Update preserves existing code. | Shop records and reserved codes have different write paths today. A managed shop-code contract would be additive and needs uniqueness/conflict validation. Keep existing UUID and path contracts. [Controller](../backend/src/modules/company/organization.controller.ts#L28), [Shop writes](../backend/src/modules/company/organization.service.ts#L93) |
| `POST /companies/:companyId/organization/departments`, `PATCH /companies/:companyId/organization/departments/:departmentId` | Central department write accepts `{name,active?}` and returns `{id,name,active}`. Patch preserves omitted fields. Deactivation checks employee and supervisor mappings. | Central departments are one row with null parent. Keep Account single and stable. [Controller](../backend/src/modules/company/organization.controller.ts#L80), [Department writes](../backend/src/modules/company/organization.service.ts#L129), [Deactivation check](../backend/src/modules/company/organization.service.ts#L194) |
| `POST /companies/:companyId/organization/subcategories/:subcategoryId/departments`, `PATCH /companies/:companyId/organization/subcategories/:subcategoryId/departments/:departmentId` | Same department draft/response, scoped to an eligible shop under the company. A nested PATCH can move a null-parent department to one shop under the same ID. | A move changes the current shop of all linked historical tasks and staff references. A copy creates a different department. Sharing needs a distinct rule. [Controller](../backend/src/modules/company/organization.controller.ts#L47), [Move update](../backend/src/modules/company/organization.service.ts#L162) |
| `POST /companies/:companyId/organization/employees/:employeeId/memberships` | Source company/employee path and `{companyId:target,supervisedDepartmentIds?}`. Returns target `{companyId,employeeId}`. Requires distinct authorized active companies and creates a local employee and membership for the same global user. | Shares across companies, with explicit supervisor target departments. This endpoint must keep its company semantics. Do not use it to give an employee access to PSA/PDC. [Controller](../backend/src/modules/company/organization.controller.ts#L99), [Membership sharing](../backend/src/modules/company/organization.service.ts#L217) |
| `GET /employees`, `GET /employees/:employeeId` | List supports `page,perPage,search,departmentId` and array or `{items,total,page,perPage}` output. Detail returns one employee. Rows include identity, role/activity, company, legacy department label and `organizationAssignments:[{departmentId,subcategoryName,departmentName,active}]`. Login/contact and supervisor mapping fields are permission-dependent. | Company + department IDs determine roster and supervision. Shop labels are derived. Preserve privacy filtering and tenant context in both list and detail. [Controller](../backend/src/modules/employee/employee.controller.ts#L13), [Employee reads](../backend/src/modules/employee/employee.service.ts#L16) |
| `POST /employees`, `PATCH /employees/:employeeId` | Draft includes `name`, `phone`, login/email/password fields, `active`, `roles`, legacy `department` and `supervisorDepartments`, and UUID lists `organizationDepartmentIds` and `supervisorOrganizationDepartmentIds`. Response uses employee read model. | UUID lists drive company-local assignments. Legacy names prefer a current match or central scope where supported, and ambiguous names reject. Preserve the legacy adapter and IDs. No employee-to-shop mapping is part of this change. [Controller](../backend/src/modules/employee/employee.controller.ts#L32), [Employee writes](../backend/src/modules/employee/employee.service.ts#L141), [Placement validation](../backend/src/modules/company/organization-placements.ts#L5) |

### Tasks, activity, assistance and analytics

| Endpoint | Current request and response | Hierarchy dependency and change risk |
|---|---|---|
| `GET /tasks`, `GET /tasks/:taskId` | List accepts `page,perPage,search,openOnly,dueDate,employeeIds,status,datePeriod,assignee,department,supervisor,work,departmentId`. Returns array or page. Detail returns a task row with company, department, assignment/actor/quantity/status, reference and action flags, with forwarded assignment details where authorized. No task shop field. | `departmentId` distinguishes PSA/Sales from PDC/Sales. Legacy text can match both. For unplaced tasks some filters derive membership from assignee placements. Preserve current behavior and distinguish unfiltered, central and unplaced. [Task controller](../backend/src/modules/task/task.controller.ts#L19), [Listing and visibility](../backend/src/modules/task/task.service.ts#L289), [Filters](../backend/src/modules/task/task.service.ts#L425) |
| `POST /tasks`, `PATCH /tasks/:taskId` | Draft `{title,description,dueDate,priority,assignedEmployeeIds,targetQuantity,quantityUnit,departmentId}` with optional or null create placement. Single write returns a task row. Create batch `{items}` up to 20 returns `{ids}`. Patch accepts `removeForwardedAssignmentIds` and `reassignEmployeeIds`. Omitted department preserves placement, and explicit null cannot clear an already placed task. Explicit status changes are rejected. | Writes validate company, department, manager scope and assignee roster. Preserve automatic start, assignment history and Supervisor forwarding protections. An independently stored shop would be a new optional contract with consistency checks. [Controller](../backend/src/modules/task/task.controller.ts#L74), [Placement and roster](../backend/src/modules/task/task.service.ts#L476), [Create](../backend/src/modules/task/task.service.ts#L771), [Update](../backend/src/modules/task/task.service.ts#L1124) |
| `GET /tasks/assignees`, `GET /tasks/:taskId/forward-candidates`, `POST /tasks/:taskId/forward` | Assignee options require `departmentId` and accept `taskId`, returning `id,name,active,roles,department,companyId` subject to eligibility. Candidates accept `q,page` and return `{items:[{employeeId,name}],hasMore}`. Forward takes `{employeeId}` and returns `{task,added}`. | Forwarding needs an active Admin-issued Supervisor assignment and a placed task within scope. Recipient needs active employee membership and same-department placement. Preserve the Supervisor assignment, replay safety and no-forward rules for unplaced/completed tasks. Shop visibility must not broaden roster access. [Controller](../backend/src/modules/task/task.controller.ts#L32), [Assignee SQL](../backend/src/modules/task/task.service.ts#L563), [Forwarding](../backend/src/modules/task/task.service.ts#L930) |
| `POST /tasks/:taskId/progress`, `GET /tasks/:taskId/updates`, `GET /tasks/:taskId/assignment-history`, `GET /tasks/:taskId/updates/:updateId/photo` | Own-assignment progress takes `action,quantityDone,note,incompleteReason,requestKey` and optional multipart `photo`, returns a task row. History supports `page,perPage` or legacy `pageSize` and returns `{items,total,page,perPage,hasMore}`. Photo returns protected binary evidence. Historical STARTED events and compatibility still exist. | Keep assignment permissions, replay keys, quantity/evidence and snapshot department IDs/names. Progress display can join the current department label. Preserve timestamps and add separate snapshot semantics only if approved. [Controller](../backend/src/modules/task/task.controller.ts#L93), [Progress mutations](../backend/src/modules/task/task.service.ts#L1393), [History and photo reads](../backend/src/modules/task/task-history.ts#L188) |
| `GET /dashboard`, `GET /dashboard/workload` | Company-scoped overview returns employee context, company ID, department counts with optional `subcategoryName`, and optional employee rows. Admin workload returns `{companyId,stats,groups:[{id,name,stats,departments}]}` with shop UUID groups and central/unassigned groups. | Shop totals use department grouping, and legacy unplaced work can derive groups via assignee roster. Approve non-double-counting rules before projecting one shared department into both shops. [Controller](../backend/src/modules/dashboard/dashboard.controller.ts#L4), [Department dashboard](../backend/src/modules/dashboard/dashboard.service.ts#L8), [Workload grouping](../backend/src/modules/dashboard/dashboard.service.ts#L99) |
| `GET /reports/daily-summary` | Admin company scope and optional `startDate,endDate,departmentId`. Returns pending/work totals, employee breakdown, period, department options with `subcategoryName`, selection labels and generated time. | Live and historical paths combine tasks, assignments and progress, with Asia/Kolkata cutoffs and current labels. Preserve exact department filters and historical inclusion, including `tasks.updated_at`. A historical shop filter requires defined attribution. [Controller](../backend/src/modules/report/report.controller.ts#L7), [Scope](../backend/src/modules/report/report.service.ts#L8), [Cutoff logic](../backend/src/modules/report/daily-summary.ts#L49) |
| `GET /reports/notification-logs` | Company header with `page,perPage`, paged message categories, direction, submission/delivery status, timestamps and actor/channel display data. Supervisors are denied and employees see their own activity. | `whatsapp_messages` has company and optional task references. There is no shop projection or filter. Preserve audience checks before exposing new attribution. [Controller](../backend/src/modules/report/report.controller.ts#L16), [Notification scope](../backend/src/modules/report/report.service.ts#L25) |
| `GET /assistance`, `GET /assistance/notifications` | Participant inbox with `page,perPage` and unread `{unread,previews}`. Inbox may aggregate authorized companies. | Keep company and participant checks. Shop/site text is presentation derived from placement. [Controller](../backend/src/modules/assistance/assistance.controller.ts#L16), [Inbox and labels](../backend/src/modules/assistance/assistance.service.ts#L61) |
| `GET /assistance/tasks/:taskId`, `POST /assistance/tasks/:taskId` | Read accepts paging, returns `{recipients,conversations,total,page,perPage}`. Create accepts `{message,recipientId?}` and returns `{id,companyId}`. | Task placement supplies department/shop display. If unplaced, the service can use a single distinct requester roster/supervisor department. This fallback does not establish a task shop. [Controller](../backend/src/modules/assistance/assistance.controller.ts#L32), [Organization label SQL](../backend/src/modules/assistance/assistance.service.ts#L61), [Participant checks](../backend/src/modules/assistance/assistance.service.ts#L274) |
| `GET /assistance/:conversationId`, `POST /assistance/:conversationId/messages`, `PATCH /assistance/:conversationId/read` | Conversation and paged messages, message draft `{message,recipientId?}` → `{id}`, and `{messageId}` → 204 respectively. | Preserve company/task/participant access. Any new shop label is additive to existing read models. [Controller](../backend/src/modules/assistance/assistance.controller.ts#L53), [Conversation writes and reads](../backend/src/modules/assistance/assistance.service.ts#L359) |
| `GET /meta`, `GET /ems/health` | Role/task type metadata and database readiness. | No hierarchy input or response. [Metadata](../backend/src/modules/meta/meta.controller.ts#L4), [Health](../backend/src/modules/health/health.controller.ts#L4) |

The WhatsApp webhook methods and their service dependencies are mapped in section 6.

## 5. Current frontend dependency map

| Screens and shared contracts | Verified current behavior | Impact if architecture is extended |
|---|---|---|
| Company picker, topbar, authenticated workspace, My Account | Company picker uses company UUIDs and names. Members select through `GET /auth/session` and authorized membership tuples. Admin workspace fetches `/companies` and switches a session-local company revision. Transport applies `X-Company-Id` for tasks, employees, dashboards and reports and guards stale responses. [Picker](../frontend/src/components/CompanyPicker.tsx#L6), [Topbar](../frontend/src/components/DashboardShell.tsx#L351), [Workspace](../frontend/src/app/companies/company-workspace.tsx#L39), [Transport](../frontend/src/app/lib/api.ts#L46), [Session model](../frontend/src/app/lib/session-store.ts#L56), [My Account](../frontend/src/app/my-account/page.tsx#L83) | Preserve two companies and company UUIDs. A future shop selection is a filter, with separate state from tenant or membership selection. |
| Company directory and form | Cards display returned `whatsappPrefix`, department names and an organization detail dialog. Create/edit form sends `name,description,status`. Compatibility type accepts optional `departments`. Current form has no code or shop-capability field. [Company list](../frontend/src/app/companies/page.tsx#L75), [Prefix label](../frontend/src/app/companies/page.tsx#L173), [Company form](../frontend/src/app/companies/CompanyEditor.tsx#L75), [Types](../frontend/src/app/companies/company-types.ts#L3) | Keep read compatibility for company codes and flat summaries. Exposing code management or no-shop configuration in the form needs approved API changes. |
| Organization, shop and department editor | `OrganizationSubcategory {id,name,code?,departments}` is displayed as Shop / site, with a separate central group from `uncategorizedDepartments`. The editor hides shops for `allowsSubcategories=false`. Name forms and path selection call existing shop and department endpoints. Move changes one parent. Copy creates multiple independent rows and can partially succeed. [Organization contract](../frontend/src/app/companies/organization-api.ts#L6), [Editor grouping](../frontend/src/app/companies/OrganizationEditor.tsx#L412), [Move](../frontend/src/app/companies/OrganizationEditor.tsx#L183), [Writes](../frontend/src/app/companies/OrganizationEditor.tsx#L710), [Copy](../frontend/src/app/companies/CopyDepartments.tsx#L41) | AN already has a no-shop presentation path. Display one central Account identity. Explicit shop availability needs a compatible rule or additive field. Existing copy and move actions do not share a row. |
| Team directory, employee detail and employee/supervisor forms | Lists may aggregate active companies with per-company headers and company-qualified detail links. Department selectors flatten central and shop-local departments. The form writes `organizationDepartmentIds` and `supervisorOrganizationDepartmentIds`. Department placement labels derive from related shop/department names. [Team](../frontend/src/app/employees/page.tsx#L208), [Placement labels](../frontend/src/app/employees/team-directory.ts#L64), [Detail scope](../frontend/src/app/lib/employee-detail-requests.ts#L6), [Organization fields](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L8), [Employee writes](../frontend/src/app/employees/EmployeeEditor.tsx#L315) | Preserve roster IDs, role visibility and assisted company context. Repeating Account under each shop could create duplicate checkboxes and unstable labels. Never infer employee-to-shop membership from these labels. |
| Admin management and cross-company sharing | Owner create/edit submits company UUID lists. Team sharing submits target company and optional supervised department UUIDs. [Admin create](../frontend/src/app/employees/AdminForm.tsx#L69), [Admin edit](../frontend/src/app/owners/AdminDetails.tsx#L26), [Team sharing](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L169) | Preserve company-only membership and authorization. Shop availability does not alter the set of accessible companies. |
| Task list, editor, detail and forwarding | List uses department ID filters with a name fallback. Editor requests organization with `scope=tasks`, flattens and qualifies shop+department choices and submits nullable `departmentId`. It uses department-specific assignees and batch/forward workflow controls. Details and progress/history consume task and department contracts. [Task list](../frontend/src/app/tasks/page.tsx#L86), [Filter fallback](../frontend/src/app/tasks/page.tsx#L390), [Department selector](../frontend/src/app/tasks/TaskDepartmentField.tsx#L15), [Task editor](../frontend/src/app/tasks/TaskEditor.tsx#L140), [Forwarding](../frontend/src/app/tasks/TaskForwardDialog.tsx#L66), [History](../frontend/src/app/tasks/TaskUpdates.tsx#L98), [Task type](../frontend/src/app/dashboard/types.ts#L23) | Qualify PSA/Sales and PDC/Sales without losing UUID filtering. Preserve no-department and central Account choices. A directly selected task shop requires an additive task field. Do not duplicate Account options. |
| Admin and Supervisor dashboards | Admin fetches workload per active company and sums company stats. Workload groups carry shop/site, central or unassigned labels. Organization overview consumes optional `subcategoryName`. Supervisor combines personal/team data under active company scope. [Admin dashboard](../frontend/src/app/dashboard/AdminDashboard.tsx#L104), [Workload DTO](../frontend/src/app/dashboard/company-overview.ts#L26), [Organization overview](../frontend/src/app/dashboard/OrganizationOverview.tsx#L85), [Supervisor dashboard](../frontend/src/app/dashboard/SupervisorDashboard.tsx#L25) | Preserve global totals and establish how shared work appears in shop groupings. Group sums must not count the same Account task twice. |
| Daily reports, PDF and Activity | Daily summary sends company, dates and department UUID. Department labels include optional shop name and copy distinguishes historical and unknown placement. PDF consumes company/department labels. Activity reads paginated notification logs with company scope. [Report query](../frontend/src/app/daily-reports/page.tsx#L38), [Departments and history](../frontend/src/app/daily-reports/page.tsx#L141), [PDF labels](../frontend/src/app/daily-reports/report-pdf.ts#L91), [Activity](../frontend/src/app/activity/page.tsx#L115) | Distinguish duplicate Sales choices. Preserve historical filters, unknown placement and company labels. Shop filters and PDF attribution require agreed data semantics. |
| Assistance and notifications | Assistance links carry conversation ID and company ID. Thread renders `departmentName` and `subcategoryName`, with a company-wide fallback. The description helper strips only an exact matching organization prefix. [Assistance API](../frontend/src/app/assistance/assistance-api.ts#L7), [Thread](../frontend/src/app/assistance/AssistanceThread.tsx#L103), [Description helper](../frontend/src/app/assistance/task-description.ts#L3) | Preserve company-scoped links and participant privacy. Shared department text must avoid implying exclusive membership or an inferred historical shop. |

## 6. WhatsApp routing audit

### Verified current flow

| Stage | Current behavior |
|---|---|
| `GET /api/whatsapp/webhook` | Subscription challenge reads mode, verify token and challenge and returns the validated challenge. No tenant or shop input. [Webhook verification](../backend/src/modules/whatsapp/whatsapp.controller.ts#L86) |
| `POST /api/whatsapp/webhook` | Accepts provider events, checks raw-body signature, configured phone-number ID, sender/message IDs and timestamp window. Dashboard interactions go to navigation. Text reaches dashboard routing first and other TASK text reaches task intake. Acknowledges `{received:true}`. Channel and signing environment variables configure the provider, and `WHATSAPP_TEAM_USER_IDS` limits team accounts eligible for this ingress. [Raw body](../backend/src/create-app.ts#L19), [Webhook dispatch](../backend/src/modules/whatsapp/whatsapp.controller.ts#L115), [TASK sender configuration](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L329) |
| TASK parser | At the time of this audit, `TASK` required seven nonempty labeled fields. Current syntax requires `Company`, `Subcategory`, `Department`, `Title`, `Assign To`, and `Due Date`. `Description` is optional. The parser rejects unknown or duplicate labels and invalid `DD-MM-YYYY` dates. It parses names and has no code resolver. [Current syntax](../backend/README.md#whatsapp-task-intake) |
| Company and sender lookup | Resolves active Admin account phone or configured team identity, including the company-local employee phone for team roles. Checks active user, role, membership, company and auth version, and rejects multiple eligible sender/company matches. `Company` compares with normalized `companies.name` only. It does not compare `whatsapp_prefix` or search shop codes. Rechecks binding during writes. [Sender resolution](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L329), [Transaction](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L395) |
| Shop and department lookup | Requires normalized `subcategories.name` in the resolved company and a matching active department whose `subcategory_id = s.id`. Both Sales names can resolve via their respective named shops. A null-parent Account or AN department cannot reach the current placement query. [Placement SQL](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L564) |
| Recipient and permissions | Employees cannot create TASKs. Admin may assign eligible active Employees or Supervisors. Supervisor may assign Employees in supervised scope. Exact normalized employee name is disambiguated by tenant, role, membership, department and registered phone. Multiple matches reject. The normal TASK path accepts a registered phone without a verification timestamp. The notification-only Dev mode has its own verification or service-window checks and creates no task. [TASK guards](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L76), [Department roster](../backend/src/modules/task/task.service.ts#L563), [Recipient lookup](../backend/src/modules/task/task.service.ts#L630), [Notification-only mode](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L238) |
| Persistence and replay | Claims the inbound provider event, resolves placement, then uses `TaskService.createInCompany` in a company-scoped transaction. Persists company ID, department ID, origin message link, auto-started assignments and history, inbound task linkage and outbound intents. The dedupe key is `(provider_channel_id,inbound_event_key)`. No shop ID is persisted independently. Bad-request/forbidden responses are limited by the sender service window. [Transactional intake](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L395), [Task creation](../backend/src/modules/task/task.service.ts#L771), [Inbound unique index](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L101) |
| Outbound confirmation and provider status | Normal TASK sends a confirmation and `_tms_task_assignment` after commit with reference header and nine body parameters in order: assignee, reference, assigner, company, subcategory, department, title, date and description. The notification-only path uses seven body fields. Status callback path logs validated statuses without updating delivery-state columns. The actual deployed Meta template and handset delivery were not inspected. [Outbound construction](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L496), [Template API](../backend/src/modules/whatsapp/meta-whatsapp.client.ts#L96), [Callback path](../backend/src/modules/whatsapp/whatsapp.controller.ts#L257), [Payload regression](../backend/test/whatsapp-task.integration.cjs#L197) |

### Dashboard, notification and report dependencies

- The separate WhatsApp read commands include `ALL TASKS`, dated `ALL TASKS`, `PENDING TASKS`, `COMPLETED TASKS`, `NEXT`, `PREVIOUS` and `BACK`. Sender discovery spans authorized companies. Admin, Supervisor and Employee views keep distinct visibility rules. [Dashboard parser](../backend/src/modules/whatsapp/dashboard-command.ts#L34), [Router](../backend/src/modules/whatsapp/whatsapp-command-router.service.ts#L53), [Authorization](../backend/src/modules/whatsapp/whatsapp-dashboard-access.service.ts#L25)
- Admin navigation follows company → subcategory → department → status/list/detail. Synthetic `Uncategorized` can group null-parent departments and unplaced work, with a separate `No department` choice. Exact shop filter uses the current department parent. A shared Account appears as central rather than under both shops. [Navigation view](../backend/src/modules/whatsapp/whatsapp-dashboard-navigation-view.service.ts#L107), [Hierarchy SQL](../backend/src/modules/whatsapp/whatsapp-dashboard.service.ts#L188), [Filters](../backend/src/modules/whatsapp/whatsapp-dashboard.service.ts#L434)
- Dashboard session context and action tokens store company, subcategory, department and task selections. Null has meaning distinct from unfiltered. Cursors are bound to selected scope. Existing short-lived sessions need compatible decoding or an approved reset/expiry plan if context keys change. Preserve sender/user scoping, replay fences and role checks in both RLS modes. [Session DTO](../backend/src/modules/whatsapp/dashboard-session.ts#L9), [Cursor scope](../backend/src/modules/whatsapp/whatsapp-dashboard.service.ts#L274), [Navigation verification](../backend/src/modules/whatsapp/whatsapp-dashboard-navigation.service.ts#L93), [Session store](../backend/src/modules/whatsapp/whatsapp-dashboard-session.store.ts#L20)
- Web notification logs already scope by company and sometimes employee. They do not expose a shop field. Live WhatsApp task reads and web daily summaries are separate. Dormant DDL for scheduled snapshot delivery does not prove a current sending workflow. [Notification logs](../backend/src/modules/report/report.service.ts#L25), [Daily summary](../backend/src/modules/report/daily-summary.ts#L132), [Snapshot ledger fields](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L7)

### Approved routing compared with intake today

| Code | Required resolution | Required change to evaluate |
|---|---|---|
| `AN` | Paras Real Estate company and no shop, with company-level Account, Sales and Legal | Resolve approved company code to existing company ID, support a verified no-shop selection, and allow active direct departments. A compatibility convention for the currently required nonempty `Subcategory` value still needs approval. |
| `PSA` | Paras Saree Arts and PSA, with PSA Production/Sales or the shared Account | Resolve the shop code to its parent company and shop UUID. Apply shop-local and explicitly approved common department resolution. |
| `PDC` | The same Paras Saree Arts company and PDC, with PDC Sales or the shared Account | Resolve PDC to its shop UUID under the same company. Keep the two Sales IDs distinct. Shared Account stays one department identity. |

**Recommendation.** Keep the current command field labels. One option is accepting a company or approved shop alias in `Company` and validating that the existing `Subcategory` value agrees with any resolved shop. Another is accepting company code/name in `Company` and shop code/name in `Subcategory`, with an approved no-shop sentinel for AN. These choices have different compatibility effects. Preserve legacy names when unambiguous, reject unknown and conflicting codes, and apply the existing sender, membership, role and roster checks after canonical resolution. Decide explicit precedence if a central and shop-specific department can have the same display name. Preserve the existing template payload contract. The README's seven body parameters are incomplete for normal TASK, and the older WhatsApp audit describes superseded Admin-only confirmation behavior. [Code namespace constraints](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L15), [Sender checks](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L329), [README template example](../backend/README.md#L230), [Historical WhatsApp audit](WHATSAPP_BACKEND_AUDIT.md#L7)

AN's absent shop should never be synthesized as a real shop. For PSA/PDC routing into shared Account, a company-level department alone cannot identify the originating shop after the transaction. Whether to record that context on the task or as immutable origin metadata requires approval.

## 7. Target architecture gap analysis

Existing and required columns summarize verified evidence. Gap and risk columns state inferences from that evidence.

| Area | Existing implementation | Required structure | Gap | Risk |
|---|---|---|---|---|
| Company model | Tenant UUID in `companies` and company-level memberships. | Exactly the two approved business companies in the intended estate. | Live Dev has no company records. Seed spelling differs for Saree Arts. | A name-only merge can pick the wrong row because names are not unique. A shop-as-company migration would split memberships and task/report scope. |
| Shop model | Active `subcategories` table with company FK and optional code. | PSA and PDC under one Saree Arts company. No shops under AN. | Source seed can express this topology, while the current Dev target is outside its seed allowlist. Shop APIs edit display name and preserve code. | Recreating shops with new UUIDs would break department placement and active dashboard contexts. |
| Code namespaces | Independent unique `whatsapp_prefix` and non-null shop `code` rules, plus reserved exceptions. | `AN` is a company code. `PSA` and `PDC` are shop codes. | No common alias resolver or general cross-table uniqueness. Department names are separate. | Wrong-tenant routing if future names/aliases collide and the resolver picks a first match. |
| Company-level departments | One company FK plus a nullable shop FK. | AN Account, Sales and Legal belong directly to the company. | Schema adequate. Current WhatsApp TASK placement still requires a named shop. | A fake AN shop would introduce unnecessary hierarchy and incompatible reporting semantics. |
| Shop-specific departments | One department row with one shop parent. | PSA Production/Sales. PDC Sales. | Schema adequate. Name-based fallback still cannot distinguish Sales by shop. | Employee/task updates can use the wrong Sales if an integration omits UUIDs and shop context. |
| Common departments | Null-parent department appears in the central collection. | One Account available to PSA and PDC. | No explicit selected-shop applicability or shared-aware TASK routing. | Duplicate Account rows fracture identity, ACLs, roster and totals. A move makes Account exclusive to one shop. |
| Task-company relationship | Required same-company links to creator, assignments, progress and optional department. | Tasks keep existing company tenant. | No required change. | Re-keying production data by shop would invalidate many composite FKs and authorization queries. |
| Task-shop relationship | Derived from current department parent for placed work. Null placement and central placement differ. | Company-only and shared work stay supported. Independent shop attribution needs a business rule. | No direct shop or immutable shop snapshot in task/evidence. | Current parent changes can relabel historical reports or lose shared-task origin. |
| WhatsApp routing | Names only, with required direct shop/department relationship. | AN resolves to the company. PSA/PDC resolve to the same company and the respective shop. | Code resolution and central/shared qualification are missing. | Broad fallback can bypass scope or create duplicate or misrouted tasks on provider replay. |
| API compatibility | Company header, current `subcategories` and `uncategorizedDepartments` projections, IDs and labels. | Maintain existing behavior while exposing approved semantics. | Separate explicit shop visibility/attribution is missing. | Replacing keys, flattening shop context or duplicating central departments breaks existing consumers. |
| RLS and tenant isolation | Ordinary migrations install company/sender policies. This Dev target removed RLS in 0034 and uses verified application checks. | Preserve company-level auth and keep deployment security separately designed. | Dev has no independent database tenant isolation, and no approved employee-to-shop authorization model. | Relying on Dev behavior to prove client RLS isolation or omitting company predicates risks leakage. |
| Frontend dependencies | Company UUID tenant selector, central/shop display, UUID department selectors. | Preserve tenant selection and one Account identity with usable PSA/PDC context. | Explicit shared projection and task/shop context absent. | Duplicate option keys, wrong label selection, double counting, stale company switching or changed PDFs. |

## 8. Obsolete or replaceable component candidates

| Component | Evidence | Assessment |
|---|---|---|
| `organization_locations`, task/history/progress `location_id`, `single_location_placement`, `employee_location_departments` | Live catalog lacks the original table and columns. `0028` removed them, retained employee links as `employee_departments` and rebuilt same-company department FKs. [Location cutover](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts#L25) | **Verified retired schema names.** Historical migration files are active for a fresh install and stay intact. An old constraint name containing `employee_location_departments` still exists on the live employee junction and enforces its FK. |
| `organization_subcategories` and `companies.business_type` | `0032` renamed the first table to `subcategories` and dropped the second field. Current organization endpoints and seed use `public.subcategories`. [Subcategory cutover](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L6), [Organization code](../backend/src/modules/company/organization.service.ts#L52) | **Verified historical names.** The live `subcategories` table and field names `subcategories`, `subcategoryName` and `uncategorizedDepartments` are active contracts. Rename only after approved compatibility planning. |
| Legacy company summary `departments`, task `department` filter, employee name-based placement and `supervisorDepartments` | Company directory, filters and legacy fallbacks still use them. Current organization and employee APIs expose parallel, more precise UUIDs. [Company summary](../backend/src/modules/company/company.service.ts#L89), [Task filters](../backend/src/modules/task/task.service.ts#L425), [Employee input](../backend/src/modules/employee/employee.service.ts#L141) | **Active compatibility surfaces.** Prefer IDs for new features. Keep legacy behavior until client usage and a deprecation plan are approved. |
| `tasks.assigned_by` versus `original_assigner_user_id` and assignment/history actor fields | Current reads use assigning-owner fallback and original assigner joins. Task create and assignment writes populate their respective fields. [Task reads](../backend/src/modules/task/task.service.ts#L359), [Task writes](../backend/src/modules/task/task.service.ts#L771) | **Active.** Different meanings and compatibility obligations. Do not deduplicate fields as part of organization work. |
| `daily_report_snapshots` and `whatsapp_messages.report_snapshot_id` | Live catalog contains a snapshot FK and snapshot metadata. Snapshot table has zero Dev rows. No active runtime write/serve path was found in the checkout. Daily summary queries task/assignment/progress evidence. [Snapshot messaging FK](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L46), [Report queries](../backend/src/modules/report/daily-summary.ts#L49) | **Retirement candidate outside this scope.** Check external workers, archives and other authorized databases before any proposal. The FK and historical RLS references are real. |
| `TASK_START_PROMPT`, start-token columns, `DAILY_REPORT` and WhatsApp lease columns | Enum/DDL and indexes still include them. Runtime source search found no active start-token, snapshot-sender or lease-claim path for those specific fields. The normal message ledger and notification log endpoint remain active. [Ledger DDL](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L7), [Notification read](../backend/src/modules/report/report.service.ts#L25) | **Potential dormant fields/kinds.** Preserve their schema, data and existing event history. An older audit is insufficient evidence for removal. |
| Architecture notes and earlier WhatsApp audit | The backend README introduction says 11 application tables. The live catalog has 21 application tables plus the ledger. The older audit describes retired Admin-only confirmation behavior, while current TASK intake supports eligible Supervisors and the updated payload path. [README introduction](../backend/README.md#L3), [Earlier audit](WHATSAPP_BACKEND_AUDIT.md#L7), [Current TASK service](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L76) | **Documentation drift.** Use the live catalog and current source as the baseline. Documentation cleanup can accompany a later approved implementation. |

## 9. Migration and data safety assessment

**Verified live baseline.** The Dev ledger and current CLI registration match all 34 named migrations, with no pending names, extra names, duplicate names or out-of-order IDs in the inspected snapshot. The normal catalog is 33 migrations. The Dev-only `0034` is registered only on the verified endpoint. Source migrations `0020` introduced locations, `0024` introduced subcategories, `0026` scoped department names, `0027` consolidated employee placement, `0028` removed locations, `0032` renamed/added shop codes, `0033` backfilled assignment start, and `0034` disabled Dev RLS. See [Appendix B](#appendix-b--migration-ledger) and the [CLI migration registration](../backend/src/database/neon-cli.ts#L35).

**Verified data, without reading account identifiers.** One active `ADMIN` row and no memberships were observed. Every other application table is empty. The aggregate recheck independently found zero companies, memberships and tasks. The current Dev database is at account bootstrap, with no observed organization fixture. The source seed creates only the two companies and two shops under one Saree Art company, adds no departments or users, and refuses differing organization data. Its host fingerprint rejects the currently configured Dev endpoint. Any future use of this seed behavior requires separate authorization and target review. [Seed definitions](../backend/src/database/demo-seed.ts#L12), [Seed safety checks](../backend/src/database/demo-seed.ts#L29), [Seed host guard](../backend/src/database/demo-seed.ts#L95)

**Foreign keys and data at risk on a populated deployment.** Inspect `departments → subcategories` and `tasks → departments` before reparenting or renaming anything. Employee and supervisor placements, task history current and previous department IDs, and progress updates all depend on the original company/department identity. Assignment actor references and WhatsApp inbound/outbound links depend on preserving company/task IDs. Relabeling or reparenting a common department can change reporting or assistance labels immediately. Updating `tasks.updated_at` can change historical cutoff eligibility. The `0033` regression explicitly tests preserving that timestamp. [Appendix A](#appendix-a--live-public-schema-catalog), [Historical report cutoff](../backend/src/modules/report/daily-summary.ts#L82), [Auto-start migration regression](../backend/test/task-auto-start-migration.integration.cjs#L108)

| Safe option | Applicability and checks |
|---|---|
| Controlled organization data provisioning on existing schema | Enough for two companies, two shop records, direct and shop-specific departments, and a central Account viewed company-wide. Use approved stable codes and existing UUIDs on reconciliation. Preflight conflicting names/codes, parent eligibility and inactive rows. One Account row, two distinct Sales IDs, and no employee/membership remapping. |
| Additive forward migration | Appropriate if approval requires a finite shared-shop applicability relation or immutable task shop attribution. Use company-composite foreign keys, preserve current department pointers, and introduce nullable or shadow values before validation. Backfill only deterministically mapped facts and record unknowns. Exercise both empty and populated fixtures. |
| Broader structural redesign | No evidence it is required for the approved business shape. Justified only if independent shop lifecycle, reusable non-shop subcategories or relations beyond current requirements become explicit. Plan compatibility adapters and deployed data replay first. |

**Migration preflight for any populated target.** Obtain separate target authorization. Inventory actual data, validate cross-table and normalized code collisions, list central/placed departments and inactive rows, qualify duplicate Sales by shop, and snapshot counts plus link integrity for tasks, placements, progress, history and WhatsApp records. Choose mapping keys before applying any backfill. Use transactions, bounded locks, verifiable postconditions, and a reviewed recovery strategy. Preserve original migration files and ledger. Current Dev emptiness cannot be extrapolated to client or production.

## 10. RLS and security assessment

- **Verified Dev catalog.** Zero live row policies, zero enabled/forced table flags, and zero DDL event triggers. `neondb_owner` is a LOGIN role with `BYPASSRLS` and without PostgreSQL `SUPERUSER`. It is a member of `neon_superuser` with inheritance and role-set privileges. The inspected login-role view also includes Neon platform roles `cloud_admin` and `neon_service`. The `public` ACL grants `USAGE` to `PUBLIC` and `CREATE,USAGE` to `pg_database_owner`. Public tables are owned by `neondb_owner`, with no explicit table ACL entries in the snapshot. Implicit ownership and inherited privileges still apply. The security-definer `provision_company` is owned by `neondb_owner` and PUBLIC execute is revoked. [PostgreSQL role and policy behavior](https://www.postgresql.org/docs/18/ddl-rowsecurity.html), [Function authorization in source](../backend/archive/migrations/1795055400014-AddTenantPolicies.ts#L53)
- **Verified source.** Standard migrations `0014`, `0017`, `0019`, `0020`, `0022`, `0024` and `0031` define company, assignment-history and sender/session policies, with subsequent schema renames and drops. The exact Dev startup exception requires the confirmed direct endpoint, development mode, owner, recorded `0034` and clean live catalog. Application checks validate a signed, unrevoked JWT, active global identity and version, tenant membership, company/team activity, supervisor department scope and resource constraints. WhatsApp store writes include explicit sender/user predicates in Dev. [Historical company policies](../backend/archive/migrations/1795055400014-AddTenantPolicies.ts#L29), [History policies](../backend/archive/migrations/1795055400022-AddTaskHistory.ts#L75), [Dev verification](../backend/src/database/connection-verification.ts#L43), [Core scope](../backend/src/modules/core/core.service.ts#L113), [Dashboard store](../backend/src/modules/whatsapp/whatsapp-dashboard-session.store.ts#L100)
- **Risk.** Direct SQL and unscoped queries in Dev have no RLS tenant filter. Dev also lacks the assignment-history policy's append-only enforcement. A shop code resolves business context and grants no tenant or employee permissions. Any new link table or task shop field needs same-company composite constraints and explicit query predicates. If a client deployment uses RLS, include separately reviewed company policies for new tables and regression-test with a restricted role. A company-scoped policy should not silently turn shop placement into an authorization boundary. [Core scope](../backend/src/modules/core/core.service.ts#L158), [History policy test](../backend/test/task-history.integration.cjs#L258)
- **Unknown.** Client deployment roles, live RLS and data, reciprocal share rules, and provider configuration were outside this audit. The Dev owner exception and Dev catalog provide no evidence about those environments.

## 11. Regression and testing assessment

Existing source-level coverage was inspected. Test names indicate intended regression checks and do not establish current runtime pass status.

| Area | Existing coverage | Missing approved-architecture regression |
|---|---|---|
| Companies and authorization | [Company service](../backend/src/modules/company/company.service.spec.ts#L51) checks scope/filtering and central deactivation. [Cutover tests](../backend/src/modules/company/cutover.spec.ts#L266) cover tenant/auth boundaries, company provisioning and role behavior. [Web auth integration](../backend/test/web-auth.integration.cjs#L239) uses a restricted RLS role on a disposable cluster. | Exact mixed AN/Saree Arts estate under company-only membership, no tenant split by shop aliases, conflict-safe and replay-safe organization provisioning. |
| Shop/site, departments and memberships | [Organization integration](../backend/test/organization.integration.cjs#L99) covers duplicate names by shop, wrong parents, scoped rosters, sharing/revocation and the no-shop/reserved-prefix paths. | PSA/Sales and PDC/Sales stable distinct UUIDs, one shared Account UUID available in intended shop contexts, and central-to-shop move/copy protection around referenced rows. |
| Task placement, forwarding and automatic start | [Task department integration](../backend/test/task-department.integration.cjs#L71), [Forwarding integration](../backend/test/task-forwarding.integration.cjs), [Forwarding protection](../backend/test/task-forwarding-protection.integration.cjs#L270), [Task history integration](../backend/test/task-history.integration.cjs), and [Auto-start migration](../backend/test/task-auto-start-migration.integration.cjs) cover placement/authorization, forwarding restrictions, progress/evidence and historical cutoff semantics. | Same-name shop filtering, AN direct/unplaced behavior, shared Account roster restrictions and preserved forwarding, assignment/progress/membership data through any migration, and immutable or expressly unknown shop attribution. |
| WhatsApp TASK and dashboard | [Parser and transport](../backend/src/modules/whatsapp/whatsapp.spec.ts#L16), [Signed webhook dispatch](../backend/src/modules/whatsapp/whatsapp-command-webhook.spec.ts#L139), [TASK integration](../backend/test/whatsapp-task.integration.cjs#L118), [Dashboard hierarchy](../backend/src/modules/whatsapp/whatsapp-dashboard-hierarchy.spec.ts#L102), [Dashboard session ownership](../backend/src/modules/whatsapp/whatsapp-dashboard-session.store.spec.ts#L326). Covers current named placement, sender restrictions, idempotency and template shape. | AN/PSA/PDC code aliases, incompatible shop/company pairs, shared-vs-local department ambiguity, same Sales name in both shops, unchanged payload and dedupe across a routing cutover, preserved scopes and session compatibility. |
| Reports, dashboards and assistance | [Reports integration](../backend/test/reports.integration.cjs#L231) covers roles, daily cutoffs and department filters. [Company overview](../frontend/tests/dashboard-company-overview.test.mjs), [Supervisor overview](../frontend/tests/dashboard-supervisor-overview.test.mjs), and [Assistance integration](../backend/test/assistance.integration.cjs) cover totals, visibility and conversations. | Shared Account totals counted once at company level, explicit per-shop attribution, cross-midnight history, shop/department rename or move, assistance labels and authorized PDF/notification projections. |
| Frontend and Dev RLS gate | [Session switching](../frontend/tests/session.test.mjs#L591), [Company creation browser scenarios](../frontend/tests/company-creation.browser.mjs), [Forwarding browser scenarios](../frontend/tests/task-forwarding.browser.mjs), [Directory](../frontend/tests/team-directory.test.mjs#L60), [Dev migration](../backend/test/dev-rls-migration.test.cjs#L45), [Setup guard](../backend/test/neon-setup.test.cjs#L203). | Same department rendered without duplicate selections, mixed estates on desktop/mobile, company switch stale requests, shared-vs-unplaced distinction, and equivalent application authorization under standard RLS and approved Dev RLS-off modes. |

Integration runners may initialize disposable databases and apply migrations. Browser harnesses can start servers and create screenshots. No such test was run. Future validation should keep those actions on separately authorized disposable targets and use mocked WhatsApp transport.

## 12. Recommended target architecture options

| Option | Shape | Benefits | Trade-offs |
|---|---|---|---|
| **A. Reuse shops and central department** | Keep `subcategories` as the shop representation. Give each exclusive department a shop FK. Keep one Account with null parent and define it as accessible wherever the approved company-wide rule applies. Add a code resolver and explicit central selection behavior at the service/API boundary. | Smallest compatible data model. Preserves IDs, FKs, memberships, web paths and most projections. Supports no-shop AN naturally. | A null parent cannot express a finite list of selected shops. Other central departments may need a distinction from Account. Originating shop is lost if no additional context is stored for shared work. |
| **B. Reuse shops and add explicit applicability** | Preserve each department ID and existing exclusive parent. Add a same-company shared department/shop relation or equivalent explicit scope metadata for Account under PSA and PDC. Keep existing central projection and provide an additive deduplicated applicable-department read model. | Can express selected shops without copying Account, and can remain stable if another shop is added. Clarity in routing and reporting. | Need one authoritative rule across parent and shared links, integrity checks, grants/RLS as applicable, join-safe totals, code/API compatibility and migration rules. Future lifecycle for scope changes requires a decision. |
| **C. Separate domain-specific shop model** | Add explicit shops and separate optional task-shop/origin context, then bridge old `subcategories` contracts during a staged transition. Preserve stable identity or track approved mappings. | Stronger vocabulary and extensibility if independent shop lifecycle, wider scope kinds or long-lived attribution become explicit requirements. | Higher cost and risk across UI, routes, reports, dashboard cursors and historical associations. Current business shape alone does not demonstrate need for replacing the live shop table. |

**Task attribution decision across all options.** Derive shop from department if the business only needs current grouping for exclusively placed work. If reports or audit need to distinguish requests from PSA versus PDC while using the same Account, consider a nullable, validated shop ID or immutable ingress evidence. Establish whether history must carry a historical name or ID, when a change is allowed, and what unknown means. Neither an employee-to-shop inference nor reparenting Account can reconstruct original context reliably.

**Recommendation.** Evaluate A first if Account is intended to be genuinely company-wide. Evaluate B if the sharing list must remain exactly PSA/PDC or remain independent of future shops. A forward additive approach can support either. Select an architecture only after the remaining decisions are approved.

## 13. Risks and backward-compatibility concerns

| Concern | Concrete breakage | Mitigation to validate after approval |
|---|---|---|
| Name/code collisions across namespaces | Company prefix and shop code can separately accept other identical values. Company display names lack global uniqueness. A bare ambiguous value can target the wrong company. | Validate against explicit resolution scope, reject conflicting aliases, and use stable IDs for all authorized writes. Keep exact legacy-name behavior only where unambiguous. |
| Legacy central department edits | Company flat department PATCH and nested organization PATCH have different behavior. Reconciliation can deactivate central Account or a move can reclassify linked work into one shop. | Define which endpoint owns shared scope, preserve legacy response shape and check deactivation/move behavior on referenced data. |
| Double counting | Flattening one Account into two nested shop groups can duplicate selector rows, task counts, roster display and report totals. | Expose canonical department identity once by default. If both shop views show it, deduplicate totals and communicate the attribution rule. |
| Historical labels and report cutoff | Department/shop reparenting changes derived labels, and task timestamp updates can drop rows out of historical reports. | Preserve historical IDs, evidence and timestamps. Store additional context only where approved and map unknowns explicitly. |
| Assignment and permissions | Interpreting a shop code as a membership or a department group as an employee roster could give incorrect access, change forwarding, or skip exact department matching. | Keep company and department checks, preserve Supervisor forwarding and auto-start semantics, and leave employee-to-shop policy untouched. |
| WhatsApp provider and replay | Changing field syntax, custom template parameter count, event identity or actor scope could reject existing messages, misroute tasks, or duplicate sends during retry. | Maintain existing webhook and template contracts, test aliases with legacy values, preserve event keys and transaction boundaries, and revalidate stored dashboard contexts. |
| Read-only Dev evidence | The live database has no occupied organization rows and runs with RLS off. A migration can pass here and fail on real rows or under a restricted client role. | Review actual target data separately with approval, and run populated fixture and standard RLS suites before release. |

## 14. Proposed implementation sequence

1. Confirm the decisions in section 15, including the exact shared Account rule and the legacy WhatsApp value strategy. Keep employee mappings out of scope.
2. Establish a baseline regression fixture with AN, one Saree Arts company, PSA/PDC and the two Sales IDs. Include single Account identity, unplaced and historical tasks, existing supervisor/employee permissions and replayable webhook payloads.
3. Approve any additive schema/data plan and target inventory separately. Preserve stable company and department IDs. Preflight collisions, foreign keys, inactive rows and actual historical task attribution. No destructive table replacement is required by the baseline model.
4. Introduce backend resolution and read projections behind compatible contracts. Keep tenant checks and explicit company predicates in every query. Verify central, shop-specific and shared reads before exposing writes.
5. Integrate scoped WhatsApp code routing and preserve existing names, error handling, provider payloads, assignment behavior and event identity. Exercise old and new values without sending real messages.
6. Update impacted frontend selectors, organization views and report labels using department IDs. Verify one canonical shared Account choice, no AN shop selector, both Sales choices, company switching and mobile/desktop layout.
7. Validate populated and empty fixtures, both RLS modes, historical reporting and ID preservation. Review a separate authorized migration plan and rollout only after the design and data mapping are approved.

## 15. Decisions still requiring approval

1. **Shared Account scope.** Is Account company-wide for every future Saree Arts shop, or explicitly shared only by PSA and PDC?
2. **Task shop attribution.** When either shop requests Account work, should the stored task stay company-wide, record an optional originating shop, or preserve shop only in ingress history? How should counts across both shops reconcile?
3. **Historical semantics.** Should reports use current shop/department names, a captured placement snapshot, or unknown for legacy rows? How should department reparenting affect historical displays?
4. **Code administration.** Is `AN` the canonical value of existing `whatsappPrefix`? What stable company alias and spelling should Saree Arts have? Who may add/change shop codes and how are cross-namespace collisions handled?
5. **WhatsApp input compatibility.** Which existing field takes an AN/PSA/PDC alias? What value represents no shop in the currently mandatory `Subcategory` line? Must canonical company/shop names remain aliases, and what happens when a central and local department share a name?
6. **API and UI compatibility.** Keep current subcategory endpoints and fields with additive shop semantics, or introduce a new versioned surface? What is the intended shared department display and explicit shop filter behavior?
7. **Data rollout.** Should the approved organization be provisioned on the confirmed Dev instance later, and by what separately authorized mechanism? The current seed host gate would reject it and the inspected database has no organization rows.
8. **Client deployment isolation.** Owners still need a separate database role/RLS plan for client deployments and evidence from populated fixtures. This audit establishes only the Dev state and the source's standard policy chain.

No design option or implementation was approved by this audit.

## Appendix A — Live public schema catalog

Catalog evidence is from the Dev snapshot in section 1. Column types and expressions are PostgreSQL catalog renderings. Each constraint below is validated. `NOT NULL` constraints are separately named in this PostgreSQL 18 catalog. Index definitions include indexes backing constraints. Counts are exact within the snapshot and contain no row content.

### Enums

| Enum | Values in order |
|---|---|
| `application_role` | `ADMIN`, `EMPLOYEE`, `SUPERVISOR` |
| `progress_kind` | `STARTED`, `PROGRESS`, `COMPLETED`, `INCOMPLETE` |
| `reminder_kind` | `DAILY_1700` |
| `task_origin` | `WEB`, `WHATSAPP` |
| `wa_delivery_status` | `SENT`, `DELIVERED`, `READ`, `FAILED` |
| `wa_direction` | `INBOUND`, `OUTBOUND` |
| `wa_kind` | `INBOUND_MESSAGE`, `INBOUND_ACTION`, `STATUS_CALLBACK`, `TASK_START_PROMPT`, `TASK_REMINDER`, `DAILY_REPORT`, `REPLY` |
| `wa_state` | `RECEIVED`, `PROCESSING`, `PROCESSED`, `REJECTED`, `QUEUED`, `SENDING`, `SUBMITTED`, `FAILED`, `UNCERTAIN`, `SUPPRESSED` |
| `work_status` | `PENDING`, `IN_PROGRESS`, `COMPLETED` |

### Public tables

#### `assistance_conversations`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `task_id` | `uuid` | No | — |
| `requester_user_id` | `uuid` | No | — |
| `recipient_user_id` | `uuid` | No | — |
| `updated_at` | `timestamp with time zone` | No | `clock_timestamp()` |

**Key and check constraints**

- Check `assistance_conversations_check` — `CHECK (requester_user_id <> recipient_user_id)`
- Foreign key `assistance_conversations_company_id_recipient_user_id_fkey` — `FOREIGN KEY (company_id, recipient_user_id) REFERENCES company_memberships(company_id, user_id)`
- Foreign key `assistance_conversations_company_id_requester_user_id_fkey` — `FOREIGN KEY (company_id, requester_user_id) REFERENCES company_memberships(company_id, user_id)`
- Foreign key `assistance_conversations_company_id_task_id_fkey` — `FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id)`
- Primary key `assistance_conversations_pkey` — `PRIMARY KEY (id)`
- Unique `assistance_conversations_company_id_id_key` — `UNIQUE (company_id, id)`
- Unique `assistance_conversations_company_id_task_id_requester_user__key` — `UNIQUE (company_id, task_id, requester_user_id, recipient_user_id)`

**Named NOT NULL constraints**

- `assistance_conversations_company_id_not_null` — `NOT NULL company_id`
- `assistance_conversations_id_not_null` — `NOT NULL id`
- `assistance_conversations_recipient_user_id_not_null` — `NOT NULL recipient_user_id`
- `assistance_conversations_requester_user_id_not_null` — `NOT NULL requester_user_id`
- `assistance_conversations_task_id_not_null` — `NOT NULL task_id`
- `assistance_conversations_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `assistance_conversations_company_id_id_key` — `CREATE UNIQUE INDEX assistance_conversations_company_id_id_key ON public.assistance_conversations USING btree (company_id, id)`
- `assistance_conversations_company_id_task_id_requester_user__key` — `CREATE UNIQUE INDEX assistance_conversations_company_id_task_id_requester_user__key ON public.assistance_conversations USING btree (company_id, task_id, requester_user_id, recipient_user_id)`
- `assistance_conversations_pkey` — `CREATE UNIQUE INDEX assistance_conversations_pkey ON public.assistance_conversations USING btree (id)`
- `ix_assistance_recipient` — `CREATE INDEX ix_assistance_recipient ON public.assistance_conversations USING btree (company_id, recipient_user_id, updated_at DESC)`
- `ix_assistance_requester` — `CREATE INDEX ix_assistance_requester ON public.assistance_conversations USING btree (company_id, requester_user_id, updated_at DESC)`

#### `assistance_messages`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `conversation_id` | `uuid` | No | — |
| `sender_user_id` | `uuid` | No | — |
| `content` | `text` | No | — |
| `created_at` | `timestamp with time zone` | No | `clock_timestamp()` |

**Key and check constraints**

- Check `assistance_messages_content_check` — `CHECK (char_length(content) <= 2000 AND btrim(content) <> ''::text)`
- Foreign key `assistance_messages_company_id_conversation_id_fkey` — `FOREIGN KEY (company_id, conversation_id) REFERENCES assistance_conversations(company_id, id)`
- Foreign key `assistance_messages_company_id_sender_user_id_fkey` — `FOREIGN KEY (company_id, sender_user_id) REFERENCES company_memberships(company_id, user_id)`
- Primary key `assistance_messages_pkey` — `PRIMARY KEY (id)`
- Unique `assistance_messages_company_id_conversation_id_id_key` — `UNIQUE (company_id, conversation_id, id)`

**Named NOT NULL constraints**

- `assistance_messages_company_id_not_null` — `NOT NULL company_id`
- `assistance_messages_content_not_null` — `NOT NULL content`
- `assistance_messages_conversation_id_not_null` — `NOT NULL conversation_id`
- `assistance_messages_created_at_not_null` — `NOT NULL created_at`
- `assistance_messages_id_not_null` — `NOT NULL id`
- `assistance_messages_sender_user_id_not_null` — `NOT NULL sender_user_id`

**Indexes**

- `assistance_messages_company_id_conversation_id_id_key` — `CREATE UNIQUE INDEX assistance_messages_company_id_conversation_id_id_key ON public.assistance_messages USING btree (company_id, conversation_id, id)`
- `assistance_messages_pkey` — `CREATE UNIQUE INDEX assistance_messages_pkey ON public.assistance_messages USING btree (id)`
- `ix_assistance_message_history` — `CREATE INDEX ix_assistance_message_history ON public.assistance_messages USING btree (company_id, conversation_id, created_at, id)`

#### `assistance_notifications`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `conversation_id` | `uuid` | No | — |
| `message_id` | `uuid` | No | — |
| `recipient_user_id` | `uuid` | No | — |
| `created_at` | `timestamp with time zone` | No | `clock_timestamp()` |
| `read_at` | `timestamp with time zone` | Yes | — |

**Key and check constraints**

- Foreign key `assistance_notifications_company_id_conversation_id_messag_fkey` — `FOREIGN KEY (company_id, conversation_id, message_id) REFERENCES assistance_messages(company_id, conversation_id, id)`
- Foreign key `assistance_notifications_company_id_recipient_user_id_fkey` — `FOREIGN KEY (company_id, recipient_user_id) REFERENCES company_memberships(company_id, user_id)`
- Primary key `assistance_notifications_pkey` — `PRIMARY KEY (id)`
- Unique `assistance_notifications_message_id_key` — `UNIQUE (message_id)`

**Named NOT NULL constraints**

- `assistance_notifications_company_id_not_null` — `NOT NULL company_id`
- `assistance_notifications_conversation_id_not_null` — `NOT NULL conversation_id`
- `assistance_notifications_created_at_not_null` — `NOT NULL created_at`
- `assistance_notifications_id_not_null` — `NOT NULL id`
- `assistance_notifications_message_id_not_null` — `NOT NULL message_id`
- `assistance_notifications_recipient_user_id_not_null` — `NOT NULL recipient_user_id`

**Indexes**

- `assistance_notifications_message_id_key` — `CREATE UNIQUE INDEX assistance_notifications_message_id_key ON public.assistance_notifications USING btree (message_id)`
- `assistance_notifications_pkey` — `CREATE UNIQUE INDEX assistance_notifications_pkey ON public.assistance_notifications USING btree (id)`
- `ix_assistance_conversation_unread` — `CREATE INDEX ix_assistance_conversation_unread ON public.assistance_notifications USING btree (company_id, recipient_user_id, conversation_id) WHERE (read_at IS NULL)`
- `ix_assistance_unread` — `CREATE INDEX ix_assistance_unread ON public.assistance_notifications USING btree (company_id, recipient_user_id, created_at DESC, id) WHERE (read_at IS NULL)`

#### `companies`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `name` | `character varying(120)` | No | — |
| `description` | `character varying(500)` | Yes | — |
| `whatsapp_prefix` | `character varying(32)` | No | — |
| `timezone` | `character varying(64)` | No | — |
| `is_active` | `boolean` | No | `true` |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |
| `allows_subcategories` | `boolean` | No | `true` |
| `subcategory_parent_id` | `uuid` | Yes | Stored ` CASE     WHEN allows_subcategories THEN id     ELSE NULL::uuid END` |

**Key and check constraints**

- Check `ck_companies_name` — `CHECK (btrim(name::text) <> ''::text)`
- Check `ck_companies_shop_prefix_reserved` — `CHECK (whatsapp_prefix::text <> ALL (ARRAY['PSA'::character varying, 'PDC'::character varying]::text[]))`
- Check `ck_companies_timezone` — `CHECK (timezone::text = 'Asia/Kolkata'::text)`
- Check `ck_companies_whatsapp_prefix` — `CHECK (whatsapp_prefix::text ~ '^[A-Z0-9][A-Z0-9 _-]{0,31}$'::text AND whatsapp_prefix::text = btrim(whatsapp_prefix::text) AND POSITION(('  '::text) IN (whatsapp_prefix)) = 0)`
- Primary key `companies_pkey` — `PRIMARY KEY (id)`
- Unique `uq_companies_subcategory_parent_id` — `UNIQUE (subcategory_parent_id)`
- Unique `uq_companies_whatsapp_prefix` — `UNIQUE (whatsapp_prefix)`

**Named NOT NULL constraints**

- `companies_allows_subcategories_not_null` — `NOT NULL allows_subcategories`
- `companies_created_at_not_null` — `NOT NULL created_at`
- `companies_id_not_null` — `NOT NULL id`
- `companies_is_active_not_null` — `NOT NULL is_active`
- `companies_name_not_null` — `NOT NULL name`
- `companies_timezone_not_null` — `NOT NULL timezone`
- `companies_updated_at_not_null` — `NOT NULL updated_at`
- `companies_whatsapp_prefix_not_null` — `NOT NULL whatsapp_prefix`

**Indexes**

- `companies_pkey` — `CREATE UNIQUE INDEX companies_pkey ON public.companies USING btree (id)`
- `uq_companies_subcategory_parent_id` — `CREATE UNIQUE INDEX uq_companies_subcategory_parent_id ON public.companies USING btree (subcategory_parent_id)`
- `uq_companies_whatsapp_prefix` — `CREATE UNIQUE INDEX uq_companies_whatsapp_prefix ON public.companies USING btree (whatsapp_prefix)`

#### `company_memberships`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `company_id` | `uuid` | No | — |
| `user_id` | `uuid` | No | — |
| `role` | `application_role` | No | — |
| `employee_id` | `uuid` | Yes | — |
| `is_active` | `boolean` | No | `true` |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `ck_memberships_team_role` — `CHECK ((role <> 'ADMIN'::application_role) = (employee_id IS NOT NULL))`
- Foreign key `fk_memberships_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_memberships_employee` — `FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_memberships_user_role` — `FOREIGN KEY (user_id, role) REFERENCES users(id, role) ON DELETE RESTRICT DEFERRABLE`
- Primary key `company_memberships_pkey` — `PRIMARY KEY (company_id, user_id)`
- Unique `uq_memberships_company_user_role` — `UNIQUE (company_id, user_id, role)`

**Named NOT NULL constraints**

- `company_memberships_company_id_not_null` — `NOT NULL company_id`
- `company_memberships_created_at_not_null` — `NOT NULL created_at`
- `company_memberships_is_active_not_null` — `NOT NULL is_active`
- `company_memberships_role_not_null` — `NOT NULL role`
- `company_memberships_updated_at_not_null` — `NOT NULL updated_at`
- `company_memberships_user_id_not_null` — `NOT NULL user_id`

**Indexes**

- `company_memberships_pkey` — `CREATE UNIQUE INDEX company_memberships_pkey ON public.company_memberships USING btree (company_id, user_id)`
- `ix_memberships_user_active` — `CREATE INDEX ix_memberships_user_active ON public.company_memberships USING btree (user_id, is_active, company_id)`
- `uq_memberships_company_user_role` — `CREATE UNIQUE INDEX uq_memberships_company_user_role ON public.company_memberships USING btree (company_id, user_id, role)`
- `uq_memberships_employee_record` — `CREATE UNIQUE INDEX uq_memberships_employee_record ON public.company_memberships USING btree (company_id, employee_id) WHERE (employee_id IS NOT NULL)`

#### `daily_report_snapshots`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `report_date` | `date` | No | — |
| `revision` | `integer` | No | `1` |
| `timezone` | `character varying(64)` | No | — |
| `window_start_at` | `timestamp with time zone` | No | — |
| `cutoff_at` | `timestamp with time zone` | No | — |
| `generated_at` | `timestamp with time zone` | No | `now()` |
| `payload_version` | `smallint` | No | `1` |
| `payload` | `jsonb` | No | — |

**Key and check constraints**

- Check `ck_snapshots_payload` — `CHECK (jsonb_typeof(payload) = 'object'::text)`
- Check `ck_snapshots_payload_version` — `CHECK (payload_version >= 1)`
- Check `ck_snapshots_revision` — `CHECK (revision >= 1)`
- Check `ck_snapshots_timestamp_order` — `CHECK (window_start_at < cutoff_at AND generated_at >= cutoff_at)`
- Check `ck_snapshots_timezone` — `CHECK (timezone::text = 'Asia/Kolkata'::text)`
- Foreign key `fk_snapshots_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `daily_report_snapshots_pkey` — `PRIMARY KEY (id)`
- Unique `uq_snapshots_company_id` — `UNIQUE (company_id, id)`
- Unique `uq_snapshots_date_revision` — `UNIQUE (company_id, report_date, revision)`

**Named NOT NULL constraints**

- `daily_report_snapshots_company_id_not_null` — `NOT NULL company_id`
- `daily_report_snapshots_cutoff_at_not_null` — `NOT NULL cutoff_at`
- `daily_report_snapshots_generated_at_not_null` — `NOT NULL generated_at`
- `daily_report_snapshots_id_not_null` — `NOT NULL id`
- `daily_report_snapshots_payload_not_null` — `NOT NULL payload`
- `daily_report_snapshots_payload_version_not_null` — `NOT NULL payload_version`
- `daily_report_snapshots_report_date_not_null` — `NOT NULL report_date`
- `daily_report_snapshots_revision_not_null` — `NOT NULL revision`
- `daily_report_snapshots_timezone_not_null` — `NOT NULL timezone`
- `daily_report_snapshots_window_start_at_not_null` — `NOT NULL window_start_at`

**Indexes**

- `daily_report_snapshots_pkey` — `CREATE UNIQUE INDEX daily_report_snapshots_pkey ON public.daily_report_snapshots USING btree (id)`
- `uq_snapshots_company_id` — `CREATE UNIQUE INDEX uq_snapshots_company_id ON public.daily_report_snapshots USING btree (company_id, id)`
- `uq_snapshots_date_revision` — `CREATE UNIQUE INDEX uq_snapshots_date_revision ON public.daily_report_snapshots USING btree (company_id, report_date, revision)`

#### `departments`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `name` | `character varying(80)` | No | — |
| `is_active` | `boolean` | No | `true` |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |
| `subcategory_id` | `uuid` | Yes | — |

**Key and check constraints**

- Check `ck_departments_name` — `CHECK (btrim(name::text) <> ''::text)`
- Foreign key `fk_departments_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_departments_subcategory` — `FOREIGN KEY (company_id, subcategory_id) REFERENCES subcategories(company_id, id)`
- Primary key `departments_pkey` — `PRIMARY KEY (id)`
- Unique `uq_departments_company_id` — `UNIQUE (company_id, id)`

**Named NOT NULL constraints**

- `departments_company_id_not_null` — `NOT NULL company_id`
- `departments_created_at_not_null` — `NOT NULL created_at`
- `departments_id_not_null` — `NOT NULL id`
- `departments_is_active_not_null` — `NOT NULL is_active`
- `departments_name_not_null` — `NOT NULL name`
- `departments_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `departments_pkey` — `CREATE UNIQUE INDEX departments_pkey ON public.departments USING btree (id)`
- `ix_departments_company_active_name` — `CREATE INDEX ix_departments_company_active_name ON public.departments USING btree (company_id, is_active, name, id)`
- `ix_departments_subcategory` — `CREATE INDEX ix_departments_subcategory ON public.departments USING btree (company_id, subcategory_id) WHERE (subcategory_id IS NOT NULL)`
- `uq_departments_company_id` — `CREATE UNIQUE INDEX uq_departments_company_id ON public.departments USING btree (company_id, id)`
- `uq_departments_company_name` — `CREATE UNIQUE INDEX uq_departments_company_name ON public.departments USING btree (company_id, subcategory_id, lower(btrim((name)::text))) NULLS NOT DISTINCT`

#### `employee_departments`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `company_id` | `uuid` | No | — |
| `employee_id` | `uuid` | No | — |
| `department_id` | `uuid` | No | — |

**Key and check constraints**

- Foreign key `employee_location_departments_company_id_employee_id_fkey` — `FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)`
- Foreign key `fk_employee_department` — `FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)`
- Primary key `employee_departments_pkey` — `PRIMARY KEY (company_id, employee_id, department_id)`

**Named NOT NULL constraints**

- `employee_location_departments_company_id_not_null` — `NOT NULL company_id`
- `employee_location_departments_department_id_not_null` — `NOT NULL department_id`
- `employee_location_departments_employee_id_not_null` — `NOT NULL employee_id`

**Indexes**

- `employee_departments_pkey` — `CREATE UNIQUE INDEX employee_departments_pkey ON public.employee_departments USING btree (company_id, employee_id, department_id)`
- `ix_employee_department_roster` — `CREATE INDEX ix_employee_department_roster ON public.employee_departments USING btree (company_id, department_id, employee_id)`

#### `employees`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `name` | `character varying(120)` | No | — |
| `whatsapp_number` | `character varying(16)` | Yes | — |
| `whatsapp_verified_at` | `timestamp with time zone` | Yes | — |
| `is_active` | `boolean` | No | `true` |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `ck_employees_name` — `CHECK (btrim(name::text) <> ''::text)`
- Check `ck_employees_whatsapp_number` — `CHECK (whatsapp_number IS NULL OR whatsapp_number::text ~ '^[+][1-9][0-9]{1,14}$'::text)`
- Check `ck_employees_whatsapp_verified` — `CHECK (whatsapp_verified_at IS NULL OR whatsapp_number IS NOT NULL)`
- Foreign key `fk_employees_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `employees_pkey` — `PRIMARY KEY (id)`
- Unique `uq_employees_company_id` — `UNIQUE (company_id, id)`

**Named NOT NULL constraints**

- `employees_company_id_not_null` — `NOT NULL company_id`
- `employees_created_at_not_null` — `NOT NULL created_at`
- `employees_id_not_null` — `NOT NULL id`
- `employees_is_active_not_null` — `NOT NULL is_active`
- `employees_name_not_null` — `NOT NULL name`
- `employees_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `employees_pkey` — `CREATE UNIQUE INDEX employees_pkey ON public.employees USING btree (id)`
- `ix_employees_company_active_name` — `CREATE INDEX ix_employees_company_active_name ON public.employees USING btree (company_id, is_active, name, id)`
- `uq_employees_company_id` — `CREATE UNIQUE INDEX uq_employees_company_id ON public.employees USING btree (company_id, id)`
- `uq_employees_company_whatsapp` — `CREATE UNIQUE INDEX uq_employees_company_whatsapp ON public.employees USING btree (company_id, whatsapp_number) WHERE (whatsapp_number IS NOT NULL)`

#### `migrations`

Rows **34**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `integer` | No | `nextval('migrations_id_seq'::regclass)` |
| `timestamp` | `bigint` | No | — |
| `name` | `character varying` | No | — |

**Key and check constraints**

- Primary key `PK_8c82d7f526340ab734260ea46be` — `PRIMARY KEY (id)`

**Named NOT NULL constraints**

- `migrations_id_not_null` — `NOT NULL id`
- `migrations_name_not_null` — `NOT NULL name`
- `migrations_timestamp_not_null` — `NOT NULL "timestamp"`

**Indexes**

- `PK_8c82d7f526340ab734260ea46be` — `CREATE UNIQUE INDEX "PK_8c82d7f526340ab734260ea46be" ON public.migrations USING btree (id)`

#### `revoked_web_sessions`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `fingerprint` | `character varying(43)` | No | — |
| `expires_at` | `timestamp with time zone` | No | — |

**Key and check constraints**

- Primary key `revoked_web_sessions_pkey` — `PRIMARY KEY (fingerprint)`

**Named NOT NULL constraints**

- `revoked_web_sessions_expires_at_not_null` — `NOT NULL expires_at`
- `revoked_web_sessions_fingerprint_not_null` — `NOT NULL fingerprint`

**Indexes**

- `ix_revoked_web_sessions_expires_at` — `CREATE INDEX ix_revoked_web_sessions_expires_at ON public.revoked_web_sessions USING btree (expires_at)`
- `revoked_web_sessions_pkey` — `CREATE UNIQUE INDEX revoked_web_sessions_pkey ON public.revoked_web_sessions USING btree (fingerprint)`

#### `subcategories`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `name` | `character varying(120)` | No | — |
| `code` | `character varying(32)` | Yes | — |

**Key and check constraints**

- Check `ck_subcategories_code` — `CHECK (code::text ~ '^[A-Z][A-Z0-9]{0,31}$'::text AND code::text <> 'AN'::text)`
- Check `subcategories_name_check` — `CHECK (btrim(name::text) <> ''::text)`
- Foreign key `fk_subcategories_enabled_company` — `FOREIGN KEY (company_id) REFERENCES companies(subcategory_parent_id)`
- Primary key `subcategories_pkey` — `PRIMARY KEY (id)`
- Unique `subcategories_company_id_id_key` — `UNIQUE (company_id, id)`
- Unique `uq_subcategories_code` — `UNIQUE (code)`

**Named NOT NULL constraints**

- `organization_subcategories_company_id_not_null` — `NOT NULL company_id`
- `organization_subcategories_id_not_null` — `NOT NULL id`
- `organization_subcategories_name_not_null` — `NOT NULL name`

**Indexes**

- `subcategories_company_id_id_key` — `CREATE UNIQUE INDEX subcategories_company_id_id_key ON public.subcategories USING btree (company_id, id)`
- `subcategories_pkey` — `CREATE UNIQUE INDEX subcategories_pkey ON public.subcategories USING btree (id)`
- `uq_subcategories_code` — `CREATE UNIQUE INDEX uq_subcategories_code ON public.subcategories USING btree (code)`
- `uq_subcategory_name` — `CREATE UNIQUE INDEX uq_subcategory_name ON public.subcategories USING btree (company_id, lower(btrim((name)::text)))`

#### `supervisor_departments`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `company_id` | `uuid` | No | — |
| `supervisor_user_id` | `uuid` | No | — |
| `department_id` | `uuid` | No | — |
| `role` | `application_role` | No | — |

**Key and check constraints**

- Check `ck_supervisor_department_role` — `CHECK (role::text = 'SUPERVISOR'::text)`
- Foreign key `fk_supervisor_department_department` — `FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)`
- Foreign key `fk_supervisor_department_membership` — `FOREIGN KEY (company_id, supervisor_user_id, role) REFERENCES company_memberships(company_id, user_id, role)`
- Primary key `supervisor_departments_pkey` — `PRIMARY KEY (company_id, supervisor_user_id, department_id)`

**Named NOT NULL constraints**

- `supervisor_departments_company_id_not_null` — `NOT NULL company_id`
- `supervisor_departments_department_id_not_null` — `NOT NULL department_id`
- `supervisor_departments_role_not_null` — `NOT NULL role`
- `supervisor_departments_supervisor_user_id_not_null` — `NOT NULL supervisor_user_id`

**Indexes**

- `ix_supervisor_department_lookup` — `CREATE INDEX ix_supervisor_department_lookup ON public.supervisor_departments USING btree (company_id, department_id, supervisor_user_id)`
- `supervisor_departments_pkey` — `CREATE UNIQUE INDEX supervisor_departments_pkey ON public.supervisor_departments USING btree (company_id, supervisor_user_id, department_id)`

#### `task_assignment_history`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `task_id` | `uuid` | No | — |
| `action` | `text` | No | — |
| `actor_user_id` | `uuid` | Yes | — |
| `actor_name` | `text` | Yes | — |
| `occurred_at` | `timestamp with time zone` | No | — |
| `previous_assignees` | `jsonb` | No | — |
| `new_assignees` | `jsonb` | No | — |
| `previous_department_id` | `uuid` | Yes | — |
| `department_id` | `uuid` | Yes | — |
| `department_name` | `text` | Yes | — |

**Key and check constraints**

- Check `task_assignment_history_action_check` — `CHECK (action = ANY (ARRAY['INITIAL'::text, 'CHANGED'::text, 'LEGACY_ADDED'::text, 'LEGACY_REMOVED'::text]))`
- Check `task_assignment_history_check1` — `CHECK (actor_user_id IS NOT NULL OR action = 'LEGACY_REMOVED'::text)`
- Check `task_assignment_history_new_assignees_check` — `CHECK (jsonb_typeof(new_assignees) = 'array'::text)`
- Check `task_assignment_history_previous_assignees_check` — `CHECK (jsonb_typeof(previous_assignees) = 'array'::text)`
- Foreign key `fk_assignment_history_department` — `FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)`
- Foreign key `task_assignment_history_company_id_actor_user_id_fkey` — `FOREIGN KEY (company_id, actor_user_id) REFERENCES company_memberships(company_id, user_id)`
- Foreign key `task_assignment_history_company_id_previous_department_id_fkey` — `FOREIGN KEY (company_id, previous_department_id) REFERENCES departments(company_id, id)`
- Foreign key `task_assignment_history_company_id_task_id_fkey` — `FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id)`
- Primary key `task_assignment_history_pkey` — `PRIMARY KEY (id)`

**Named NOT NULL constraints**

- `task_assignment_history_action_not_null` — `NOT NULL action`
- `task_assignment_history_company_id_not_null` — `NOT NULL company_id`
- `task_assignment_history_id_not_null` — `NOT NULL id`
- `task_assignment_history_new_assignees_not_null` — `NOT NULL new_assignees`
- `task_assignment_history_occurred_at_not_null` — `NOT NULL occurred_at`
- `task_assignment_history_previous_assignees_not_null` — `NOT NULL previous_assignees`
- `task_assignment_history_task_id_not_null` — `NOT NULL task_id`

**Indexes**

- `ix_task_assignment_history_time` — `CREATE INDEX ix_task_assignment_history_time ON public.task_assignment_history USING btree (company_id, task_id, occurred_at, id)`
- `task_assignment_history_pkey` — `CREATE UNIQUE INDEX task_assignment_history_pkey ON public.task_assignment_history USING btree (id)`

#### `task_assignments`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `task_id` | `uuid` | No | — |
| `employee_id` | `uuid` | No | — |
| `assigned_by_user_id` | `uuid` | No | — |
| `status` | `work_status` | No | `'PENDING'::work_status` |
| `assigned_at` | `timestamp with time zone` | No | `now()` |
| `started_at` | `timestamp with time zone` | Yes | — |
| `completed_at` | `timestamp with time zone` | Yes | — |
| `unassigned_at` | `timestamp with time zone` | Yes | — |
| `updated_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `ck_assignments_lifecycle` — `CHECK (status = 'PENDING'::work_status AND started_at IS NULL AND completed_at IS NULL OR status = 'IN_PROGRESS'::work_status AND started_at IS NOT NULL AND completed_at IS NULL OR status = 'COMPLETED'::work_status AND started_at IS NOT NULL AND completed_at IS NOT NULL)`
- Check `ck_assignments_timestamp_order` — `CHECK ((started_at IS NULL OR started_at >= assigned_at) AND (completed_at IS NULL OR completed_at >= started_at) AND (unassigned_at IS NULL OR unassigned_at >= assigned_at AND (started_at IS NULL OR unassigned_at >= started_at) AND (completed_at IS NULL OR unassigned_at >= completed_at)))`
- Foreign key `fk_assignments_actor` — `FOREIGN KEY (company_id, assigned_by_user_id) REFERENCES company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_assignments_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_assignments_employee` — `FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_assignments_task` — `FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `task_assignments_pkey` — `PRIMARY KEY (id)`
- Unique `uq_assignments_company_id` — `UNIQUE (company_id, id)`
- Unique `uq_assignments_company_task_id` — `UNIQUE (company_id, task_id, id)`

**Named NOT NULL constraints**

- `task_assignments_assigned_at_not_null` — `NOT NULL assigned_at`
- `task_assignments_assigned_by_user_id_not_null` — `NOT NULL assigned_by_user_id`
- `task_assignments_company_id_not_null` — `NOT NULL company_id`
- `task_assignments_employee_id_not_null` — `NOT NULL employee_id`
- `task_assignments_id_not_null` — `NOT NULL id`
- `task_assignments_status_not_null` — `NOT NULL status`
- `task_assignments_task_id_not_null` — `NOT NULL task_id`
- `task_assignments_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `ix_assignments_actor` — `CREATE INDEX ix_assignments_actor ON public.task_assignments USING btree (company_id, assigned_by_user_id)`
- `ix_assignments_employee_work` — `CREATE INDEX ix_assignments_employee_work ON public.task_assignments USING btree (company_id, employee_id, assigned_at DESC, id)`
- `task_assignments_pkey` — `CREATE UNIQUE INDEX task_assignments_pkey ON public.task_assignments USING btree (id)`
- `uq_assignments_company_id` — `CREATE UNIQUE INDEX uq_assignments_company_id ON public.task_assignments USING btree (company_id, id)`
- `uq_assignments_company_task_id` — `CREATE UNIQUE INDEX uq_assignments_company_task_id ON public.task_assignments USING btree (company_id, task_id, id)`
- `uq_assignments_current_employee` — `CREATE UNIQUE INDEX uq_assignments_current_employee ON public.task_assignments USING btree (company_id, task_id, employee_id) WHERE (unassigned_at IS NULL)`

#### `task_progress_updates`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `assignment_id` | `uuid` | No | — |
| `kind` | `progress_kind` | No | — |
| `source` | `task_origin` | No | — |
| `source_message_id` | `uuid` | Yes | — |
| `recorded_by_user_id` | `uuid` | Yes | — |
| `client_request_key` | `uuid` | Yes | — |
| `note` | `text` | Yes | — |
| `quantity_done` | `numeric(14,3)` | Yes | — |
| `occurred_at` | `timestamp with time zone` | No | — |
| `recorded_at` | `timestamp with time zone` | No | `now()` |
| `photo_bytes` | `bytea` | Yes | — |
| `photo_mime` | `text` | Yes | — |
| `employee_name` | `text` | Yes | — |
| `department_id` | `uuid` | Yes | — |
| `incomplete_reason` | `text` | Yes | — |

**Key and check constraints**

- Check `ck_progress_incomplete_reason` — `CHECK ( CASE     WHEN kind::text = 'INCOMPLETE'::text THEN source = 'WEB'::task_origin AND incomplete_reason IS NOT NULL AND char_length(incomplete_reason) >= 3 AND char_length(incomplete_reason) <= 2000 AND incomplete_reason ~ '[^[:space:]]'::text     ELSE incomplete_reason IS NULL END)`
- Check `ck_progress_note` — `CHECK (note IS NULL OR btrim(note) <> ''::text)`
- Check `ck_progress_quantity` — `CHECK (quantity_done IS NULL OR quantity_done >= 0::numeric AND quantity_done < 'Infinity'::numeric)`
- Check `ck_progress_requires_update` — `CHECK (kind <> 'PROGRESS'::progress_kind OR note IS NOT NULL OR quantity_done IS NOT NULL)`
- Check `ck_progress_source` — `CHECK (source = 'WHATSAPP'::task_origin AND source_message_id IS NOT NULL AND recorded_by_user_id IS NULL AND client_request_key IS NULL OR source = 'WEB'::task_origin AND recorded_by_user_id IS NOT NULL AND source_message_id IS NULL)`
- Check `ck_progress_start_has_no_update` — `CHECK (kind <> 'STARTED'::progress_kind OR note IS NULL AND quantity_done IS NULL)`
- Check `ck_progress_web_photo` — `CHECK (photo_bytes IS NULL AND photo_mime IS NULL OR photo_bytes IS NOT NULL AND photo_mime IS NOT NULL AND source = 'WEB'::task_origin AND (kind::text = ANY (ARRAY['COMPLETED'::text, 'INCOMPLETE'::text])) AND (photo_mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text])) AND octet_length(photo_bytes) >= 1 AND octet_length(photo_bytes) <= 2097152)`
- Foreign key `fk_progress_assignment` — `FOREIGN KEY (company_id, assignment_id) REFERENCES task_assignments(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_progress_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_progress_department` — `FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)`
- Foreign key `fk_progress_message` — `FOREIGN KEY (company_id, source_message_id) REFERENCES whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_progress_web_actor` — `FOREIGN KEY (company_id, recorded_by_user_id) REFERENCES company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `task_progress_updates_pkey` — `PRIMARY KEY (id)`

**Named NOT NULL constraints**

- `task_progress_updates_assignment_id_not_null` — `NOT NULL assignment_id`
- `task_progress_updates_company_id_not_null` — `NOT NULL company_id`
- `task_progress_updates_id_not_null` — `NOT NULL id`
- `task_progress_updates_kind_not_null` — `NOT NULL kind`
- `task_progress_updates_occurred_at_not_null` — `NOT NULL occurred_at`
- `task_progress_updates_recorded_at_not_null` — `NOT NULL recorded_at`
- `task_progress_updates_source_not_null` — `NOT NULL source`

**Indexes**

- `ix_progress_assignment_time` — `CREATE INDEX ix_progress_assignment_time ON public.task_progress_updates USING btree (company_id, assignment_id, occurred_at DESC, recorded_at DESC, id)`
- `ix_progress_company_cutoff` — `CREATE INDEX ix_progress_company_cutoff ON public.task_progress_updates USING btree (company_id, occurred_at, recorded_at, assignment_id)`
- `ix_progress_web_actor` — `CREATE INDEX ix_progress_web_actor ON public.task_progress_updates USING btree (company_id, recorded_by_user_id) WHERE (recorded_by_user_id IS NOT NULL)`
- `ix_task_progress_submission` — `CREATE INDEX ix_task_progress_submission ON public.task_progress_updates USING btree (company_id, assignment_id, recorded_at DESC, id DESC)`
- `task_progress_updates_pkey` — `CREATE UNIQUE INDEX task_progress_updates_pkey ON public.task_progress_updates USING btree (id)`
- `uq_progress_completed` — `CREATE UNIQUE INDEX uq_progress_completed ON public.task_progress_updates USING btree (company_id, assignment_id) WHERE (kind = 'COMPLETED'::progress_kind)`
- `uq_progress_source_message` — `CREATE UNIQUE INDEX uq_progress_source_message ON public.task_progress_updates USING btree (company_id, source_message_id) WHERE (source_message_id IS NOT NULL)`
- `uq_progress_started` — `CREATE UNIQUE INDEX uq_progress_started ON public.task_progress_updates USING btree (company_id, assignment_id) WHERE (kind = 'STARTED'::progress_kind)`
- `uq_progress_web_request` — `CREATE UNIQUE INDEX uq_progress_web_request ON public.task_progress_updates USING btree (company_id, assignment_id, client_request_key) WHERE (client_request_key IS NOT NULL)`

#### `task_reminder_deliveries`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `assignment_id` | `uuid` | No | — |
| `reminder_type` | `reminder_kind` | No | `'DAILY_1700'::reminder_kind` |
| `local_date` | `date` | No | — |
| `scheduled_at` | `timestamp with time zone` | No | — |
| `timezone` | `character varying(64)` | No | — |
| `message_id` | `uuid` | No | — |
| `created_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `ck_reminders_timezone` — `CHECK (timezone::text = 'Asia/Kolkata'::text)`
- Foreign key `fk_reminders_assignment` — `FOREIGN KEY (company_id, assignment_id) REFERENCES task_assignments(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_reminders_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_reminders_message` — `FOREIGN KEY (company_id, message_id) REFERENCES whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `task_reminder_deliveries_pkey` — `PRIMARY KEY (id)`
- Unique `uq_reminders_message` — `UNIQUE (company_id, message_id)`
- Unique `uq_reminders_reservation` — `UNIQUE (company_id, assignment_id, reminder_type, local_date)`

**Named NOT NULL constraints**

- `task_reminder_deliveries_assignment_id_not_null` — `NOT NULL assignment_id`
- `task_reminder_deliveries_company_id_not_null` — `NOT NULL company_id`
- `task_reminder_deliveries_created_at_not_null` — `NOT NULL created_at`
- `task_reminder_deliveries_id_not_null` — `NOT NULL id`
- `task_reminder_deliveries_local_date_not_null` — `NOT NULL local_date`
- `task_reminder_deliveries_message_id_not_null` — `NOT NULL message_id`
- `task_reminder_deliveries_reminder_type_not_null` — `NOT NULL reminder_type`
- `task_reminder_deliveries_scheduled_at_not_null` — `NOT NULL scheduled_at`
- `task_reminder_deliveries_timezone_not_null` — `NOT NULL timezone`

**Indexes**

- `ix_reminders_company_date` — `CREATE INDEX ix_reminders_company_date ON public.task_reminder_deliveries USING btree (company_id, local_date DESC, scheduled_at DESC, id)`
- `task_reminder_deliveries_pkey` — `CREATE UNIQUE INDEX task_reminder_deliveries_pkey ON public.task_reminder_deliveries USING btree (id)`
- `uq_reminders_message` — `CREATE UNIQUE INDEX uq_reminders_message ON public.task_reminder_deliveries USING btree (company_id, message_id)`
- `uq_reminders_reservation` — `CREATE UNIQUE INDEX uq_reminders_reservation ON public.task_reminder_deliveries USING btree (company_id, assignment_id, reminder_type, local_date)`

#### `tasks`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `created_by_user_id` | `uuid` | No | — |
| `origin` | `task_origin` | No | — |
| `origin_message_id` | `uuid` | Yes | — |
| `create_request_key` | `uuid` | Yes | — |
| `title` | `character varying(255)` | No | — |
| `description` | `text` | No | `''::text` |
| `target_quantity` | `numeric(14,3)` | Yes | — |
| `quantity_unit` | `character varying(32)` | Yes | — |
| `due_at` | `timestamp with time zone` | No | — |
| `status` | `work_status` | No | `'PENDING'::work_status` |
| `started_at` | `timestamp with time zone` | Yes | — |
| `completed_at` | `timestamp with time zone` | Yes | — |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |
| `assigned_by` | `uuid` | Yes | — |
| `department_id` | `uuid` | Yes | — |
| `original_assigner_user_id` | `uuid` | Yes | — |
| `priority` | `text` | Yes | — |
| `reference_id` | `character varying(10)` | No | — |

**Key and check constraints**

- Check `ck_tasks_lifecycle` — `CHECK (status = 'PENDING'::work_status AND started_at IS NULL AND completed_at IS NULL OR status = 'IN_PROGRESS'::work_status AND started_at IS NOT NULL AND completed_at IS NULL OR status = 'COMPLETED'::work_status AND started_at IS NOT NULL AND completed_at IS NOT NULL)`
- Check `ck_tasks_origin` — `CHECK (origin = 'WHATSAPP'::task_origin AND origin_message_id IS NOT NULL AND create_request_key IS NULL OR origin = 'WEB'::task_origin AND origin_message_id IS NULL)`
- Check `ck_tasks_priority` — `CHECK (priority = ANY (ARRAY['LOW'::text, 'MEDIUM'::text, 'HIGH'::text, 'CRITICAL'::text]))`
- Check `ck_tasks_quantity` — `CHECK (target_quantity IS NULL AND quantity_unit IS NULL OR target_quantity IS NOT NULL AND quantity_unit IS NOT NULL AND target_quantity > 0::numeric AND target_quantity < 'Infinity'::numeric AND btrim(quantity_unit::text) <> ''::text)`
- Check `ck_tasks_timestamp_order` — `CHECK ((started_at IS NULL OR started_at >= created_at) AND (completed_at IS NULL OR completed_at >= started_at))`
- Check `ck_tasks_title` — `CHECK (btrim(title::text) <> ''::text)`
- Foreign key `fk_tasks_assigned_by` — `FOREIGN KEY (assigned_by) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_tasks_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_tasks_creator` — `FOREIGN KEY (company_id, created_by_user_id) REFERENCES company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_tasks_department` — `FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)`
- Foreign key `fk_tasks_origin_message` — `FOREIGN KEY (company_id, origin_message_id) REFERENCES whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_tasks_original_assigner` — `FOREIGN KEY (company_id, original_assigner_user_id) REFERENCES company_memberships(company_id, user_id)`
- Primary key `tasks_pkey` — `PRIMARY KEY (id)`
- Unique `uq_tasks_company_id` — `UNIQUE (company_id, id)`
- Unique `uq_tasks_reference_id` — `UNIQUE (reference_id)`

**Named NOT NULL constraints**

- `tasks_company_id_not_null` — `NOT NULL company_id`
- `tasks_created_at_not_null` — `NOT NULL created_at`
- `tasks_created_by_user_id_not_null` — `NOT NULL created_by_user_id`
- `tasks_description_not_null` — `NOT NULL description`
- `tasks_due_at_not_null` — `NOT NULL due_at`
- `tasks_id_not_null` — `NOT NULL id`
- `tasks_origin_not_null` — `NOT NULL origin`
- `tasks_reference_id_not_null` — `NOT NULL reference_id`
- `tasks_status_not_null` — `NOT NULL status`
- `tasks_title_not_null` — `NOT NULL title`
- `tasks_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `ix_tasks_company_created` — `CREATE INDEX ix_tasks_company_created ON public.tasks USING btree (company_id, created_at DESC, id)`
- `ix_tasks_company_creator` — `CREATE INDEX ix_tasks_company_creator ON public.tasks USING btree (company_id, created_by_user_id, created_at DESC, id)`
- `ix_tasks_company_due_open` — `CREATE INDEX ix_tasks_company_due_open ON public.tasks USING btree (company_id, due_at, id) WHERE (status = ANY (ARRAY['PENDING'::work_status, 'IN_PROGRESS'::work_status]))`
- `ix_tasks_department_created` — `CREATE INDEX ix_tasks_department_created ON public.tasks USING btree (company_id, department_id, created_at DESC, id) WHERE (department_id IS NOT NULL)`
- `tasks_pkey` — `CREATE UNIQUE INDEX tasks_pkey ON public.tasks USING btree (id)`
- `uq_tasks_company_id` — `CREATE UNIQUE INDEX uq_tasks_company_id ON public.tasks USING btree (company_id, id)`
- `uq_tasks_origin_message` — `CREATE UNIQUE INDEX uq_tasks_origin_message ON public.tasks USING btree (company_id, origin_message_id) WHERE (origin_message_id IS NOT NULL)`
- `uq_tasks_reference_id` — `CREATE UNIQUE INDEX uq_tasks_reference_id ON public.tasks USING btree (reference_id)`
- `uq_tasks_web_request` — `CREATE UNIQUE INDEX uq_tasks_web_request ON public.tasks USING btree (company_id, created_by_user_id, create_request_key) WHERE (create_request_key IS NOT NULL)`

#### `users`

Rows **1**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `email` | `character varying(254)` | No | — |
| `display_name` | `character varying(120)` | No | — |
| `password_hash` | `text` | No | — |
| `role` | `application_role` | No | — |
| `is_active` | `boolean` | No | `true` |
| `auth_version` | `integer` | No | `1` |
| `whatsapp_number` | `character varying(16)` | Yes | — |
| `whatsapp_verified_at` | `timestamp with time zone` | Yes | — |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |
| `is_shared_team_account` | `boolean` | No | `false` |

**Key and check constraints**

- Check `ck_users_auth_version` — `CHECK (auth_version >= 1)`
- Check `ck_users_display_name` — `CHECK (btrim(display_name::text) <> ''::text)`
- Check `ck_users_email` — `CHECK (email::text = lower(btrim(email::text)) AND btrim(email::text) <> ''::text)`
- Check `ck_users_password_hash` — `CHECK (btrim(password_hash) <> ''::text)`
- Check `ck_users_whatsapp_number` — `CHECK (whatsapp_number IS NULL OR whatsapp_number::text ~ '^[+][1-9][0-9]{1,14}$'::text)`
- Check `ck_users_whatsapp_role` — `CHECK (whatsapp_number IS NULL OR role = 'ADMIN'::application_role)`
- Check `ck_users_whatsapp_verified` — `CHECK (whatsapp_verified_at IS NULL OR whatsapp_number IS NOT NULL)`
- Primary key `users_pkey` — `PRIMARY KEY (id)`
- Unique `uq_users_email` — `UNIQUE (email)`
- Unique `uq_users_id_role` — `UNIQUE (id, role)`

**Named NOT NULL constraints**

- `users_auth_version_not_null` — `NOT NULL auth_version`
- `users_created_at_not_null` — `NOT NULL created_at`
- `users_display_name_not_null` — `NOT NULL display_name`
- `users_email_not_null` — `NOT NULL email`
- `users_id_not_null` — `NOT NULL id`
- `users_is_active_not_null` — `NOT NULL is_active`
- `users_is_shared_team_account_not_null` — `NOT NULL is_shared_team_account`
- `users_password_hash_not_null` — `NOT NULL password_hash`
- `users_role_not_null` — `NOT NULL role`
- `users_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `uq_users_email` — `CREATE UNIQUE INDEX uq_users_email ON public.users USING btree (email)`
- `uq_users_id_role` — `CREATE UNIQUE INDEX uq_users_id_role ON public.users USING btree (id, role)`
- `uq_users_whatsapp_number` — `CREATE UNIQUE INDEX uq_users_whatsapp_number ON public.users USING btree (whatsapp_number) WHERE (whatsapp_number IS NOT NULL)`
- `users_pkey` — `CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)`

#### `whatsapp_dashboard_events`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `sender_key` | `character varying(64)` | No | — |
| `event_id` | `character varying(255)` | No | — |
| `user_id` | `uuid` | No | — |
| `state` | `character varying(16)` | No | — |
| `session_version` | `integer` | Yes | — |
| `submitted_parts` | `integer` | No | `0` |
| `last_error_code` | `character varying(80)` | Yes | — |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `whatsapp_dashboard_events_event_id_check` — `CHECK (btrim(event_id::text) <> ''::text)`
- Check `whatsapp_dashboard_events_sender_key_check` — `CHECK (sender_key::text ~ '^[a-f0-9]{64}$'::text)`
- Check `whatsapp_dashboard_events_state_check` — `CHECK (state::text = ANY (ARRAY['PROCESSING'::character varying, 'PREPARED'::character varying, 'SENDING'::character varying, 'SUBMITTED'::character varying, 'FAILED'::character varying, 'UNCERTAIN'::character varying, 'REJECTED'::character varying]::text[]))`
- Check `whatsapp_dashboard_events_submitted_parts_check` — `CHECK (submitted_parts >= 0)`
- Foreign key `whatsapp_dashboard_events_user_id_fkey` — `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT`
- Primary key `whatsapp_dashboard_events_pkey` — `PRIMARY KEY (sender_key, event_id)`

**Named NOT NULL constraints**

- `whatsapp_dashboard_events_created_at_not_null` — `NOT NULL created_at`
- `whatsapp_dashboard_events_event_id_not_null` — `NOT NULL event_id`
- `whatsapp_dashboard_events_sender_key_not_null` — `NOT NULL sender_key`
- `whatsapp_dashboard_events_state_not_null` — `NOT NULL state`
- `whatsapp_dashboard_events_submitted_parts_not_null` — `NOT NULL submitted_parts`
- `whatsapp_dashboard_events_updated_at_not_null` — `NOT NULL updated_at`
- `whatsapp_dashboard_events_user_id_not_null` — `NOT NULL user_id`

**Indexes**

- `ix_dashboard_event_created` — `CREATE INDEX ix_dashboard_event_created ON public.whatsapp_dashboard_events USING btree (created_at)`
- `whatsapp_dashboard_events_pkey` — `CREATE UNIQUE INDEX whatsapp_dashboard_events_pkey ON public.whatsapp_dashboard_events USING btree (sender_key, event_id)`

#### `whatsapp_dashboard_sessions`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `sender_key` | `character varying(64)` | No | — |
| `user_id` | `uuid` | No | — |
| `role` | `application_role` | No | — |
| `auth_version` | `integer` | No | — |
| `version` | `integer` | No | — |
| `context` | `jsonb` | No | — |
| `offers` | `jsonb` | No | — |
| `created_at` | `timestamp with time zone` | No | — |
| `expires_at` | `timestamp with time zone` | No | — |

**Key and check constraints**

- Check `whatsapp_dashboard_sessions_auth_version_check` — `CHECK (auth_version > 0)`
- Check `whatsapp_dashboard_sessions_check` — `CHECK (expires_at > created_at)`
- Check `whatsapp_dashboard_sessions_context_check` — `CHECK (jsonb_typeof(context) = 'object'::text)`
- Check `whatsapp_dashboard_sessions_offers_check` — `CHECK (jsonb_typeof(offers) = 'array'::text AND jsonb_array_length(offers) <= 10)`
- Check `whatsapp_dashboard_sessions_sender_key_check` — `CHECK (sender_key::text ~ '^[a-f0-9]{64}$'::text)`
- Check `whatsapp_dashboard_sessions_version_check` — `CHECK (version > 0)`
- Foreign key `whatsapp_dashboard_sessions_user_id_fkey` — `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT`
- Primary key `whatsapp_dashboard_sessions_pkey` — `PRIMARY KEY (sender_key)`

**Named NOT NULL constraints**

- `whatsapp_dashboard_sessions_auth_version_not_null` — `NOT NULL auth_version`
- `whatsapp_dashboard_sessions_context_not_null` — `NOT NULL context`
- `whatsapp_dashboard_sessions_created_at_not_null` — `NOT NULL created_at`
- `whatsapp_dashboard_sessions_expires_at_not_null` — `NOT NULL expires_at`
- `whatsapp_dashboard_sessions_offers_not_null` — `NOT NULL offers`
- `whatsapp_dashboard_sessions_role_not_null` — `NOT NULL role`
- `whatsapp_dashboard_sessions_sender_key_not_null` — `NOT NULL sender_key`
- `whatsapp_dashboard_sessions_user_id_not_null` — `NOT NULL user_id`
- `whatsapp_dashboard_sessions_version_not_null` — `NOT NULL version`

**Indexes**

- `ix_dashboard_session_expiry` — `CREATE INDEX ix_dashboard_session_expiry ON public.whatsapp_dashboard_sessions USING btree (expires_at)`
- `whatsapp_dashboard_sessions_pkey` — `CREATE UNIQUE INDEX whatsapp_dashboard_sessions_pkey ON public.whatsapp_dashboard_sessions USING btree (sender_key)`

#### `whatsapp_messages`

Rows **0**. Owner `neondb_owner`. RLS off, FORCE RLS off.

| Column | Type | Nullable | Default or stored expression |
|---|---|---|---|
| `id` | `uuid` | No | `gen_random_uuid()` |
| `company_id` | `uuid` | No | — |
| `provider_channel_id` | `character varying(128)` | No | — |
| `direction` | `wa_direction` | No | — |
| `kind` | `wa_kind` | No | — |
| `state` | `wa_state` | No | — |
| `provider_message_id` | `character varying(255)` | Yes | — |
| `inbound_event_key` | `character varying(255)` | Yes | — |
| `outbound_intent_key` | `character varying(255)` | Yes | — |
| `peer_number` | `character varying(16)` | Yes | — |
| `employee_id` | `uuid` | Yes | — |
| `owner_user_id` | `uuid` | Yes | — |
| `task_id` | `uuid` | Yes | — |
| `assignment_id` | `uuid` | Yes | — |
| `report_snapshot_id` | `uuid` | Yes | — |
| `related_message_id` | `uuid` | Yes | — |
| `start_token_hash` | `bytea` | Yes | — |
| `start_token_expires_at` | `timestamp with time zone` | Yes | — |
| `content` | `jsonb` | No | `'{}'::jsonb` |
| `delivery_status` | `wa_delivery_status` | Yes | — |
| `delivery_status_at` | `timestamp with time zone` | Yes | — |
| `provider_occurred_at` | `timestamp with time zone` | Yes | — |
| `available_at` | `timestamp with time zone` | No | `now()` |
| `attempt_count` | `integer` | No | `0` |
| `lease_token` | `uuid` | Yes | — |
| `lease_until` | `timestamp with time zone` | Yes | — |
| `last_error_code` | `character varying(80)` | Yes | — |
| `created_at` | `timestamp with time zone` | No | `now()` |
| `updated_at` | `timestamp with time zone` | No | `now()` |

**Key and check constraints**

- Check `ck_wa_assignment_task` — `CHECK (assignment_id IS NULL OR task_id IS NOT NULL)`
- Check `ck_wa_attempt_count` — `CHECK (attempt_count >= 0)`
- Check `ck_wa_content` — `CHECK (jsonb_typeof(content) = 'object'::text)`
- Check `ck_wa_delivery_fields` — `CHECK (delivery_status IS NULL AND delivery_status_at IS NULL OR delivery_status IS NOT NULL AND delivery_status_at IS NOT NULL AND direction = 'OUTBOUND'::wa_direction AND provider_message_id IS NOT NULL)`
- Check `ck_wa_direction_kind_state_keys` — `CHECK (direction = 'INBOUND'::wa_direction AND (kind = ANY (ARRAY['INBOUND_MESSAGE'::wa_kind, 'INBOUND_ACTION'::wa_kind, 'STATUS_CALLBACK'::wa_kind])) AND (state = ANY (ARRAY['RECEIVED'::wa_state, 'PROCESSING'::wa_state, 'PROCESSED'::wa_state, 'REJECTED'::wa_state])) AND inbound_event_key IS NOT NULL AND btrim(inbound_event_key::text) <> ''::text AND outbound_intent_key IS NULL OR direction = 'OUTBOUND'::wa_direction AND (kind = ANY (ARRAY['TASK_START_PROMPT'::wa_kind, 'TASK_REMINDER'::wa_kind, 'DAILY_REPORT'::wa_kind, 'REPLY'::wa_kind])) AND (state = ANY (ARRAY['QUEUED'::wa_state, 'SENDING'::wa_state, 'SUBMITTED'::wa_state, 'FAILED'::wa_state, 'UNCERTAIN'::wa_state, 'SUPPRESSED'::wa_state])) AND outbound_intent_key IS NOT NULL AND btrim(outbound_intent_key::text) <> ''::text AND inbound_event_key IS NULL)`
- Check `ck_wa_lease` — `CHECK ((state = ANY (ARRAY['PROCESSING'::wa_state, 'SENDING'::wa_state])) AND lease_token IS NOT NULL AND lease_until IS NOT NULL OR (state <> ALL (ARRAY['PROCESSING'::wa_state, 'SENDING'::wa_state])) AND lease_token IS NULL AND lease_until IS NULL)`
- Check `ck_wa_not_self_related` — `CHECK (related_message_id IS NULL OR related_message_id <> id)`
- Check `ck_wa_one_participant` — `CHECK (employee_id IS NULL OR owner_user_id IS NULL)`
- Check `ck_wa_peer_number` — `CHECK (peer_number IS NULL AND kind = 'STATUS_CALLBACK'::wa_kind OR peer_number IS NOT NULL AND peer_number::text ~ '^[+][1-9][0-9]{1,14}$'::text)`
- Check `ck_wa_provider_channel` — `CHECK (btrim(provider_channel_id::text) <> ''::text)`
- Check `ck_wa_report_link` — `CHECK (kind = 'DAILY_REPORT'::wa_kind AND report_snapshot_id IS NOT NULL AND owner_user_id IS NOT NULL AND task_id IS NULL AND assignment_id IS NULL OR kind <> 'DAILY_REPORT'::wa_kind AND report_snapshot_id IS NULL)`
- Check `ck_wa_start_token` — `CHECK (kind = 'TASK_START_PROMPT'::wa_kind AND start_token_hash IS NOT NULL AND octet_length(start_token_hash) = 32 AND start_token_expires_at IS NOT NULL AND start_token_expires_at > created_at OR kind <> 'TASK_START_PROMPT'::wa_kind AND start_token_hash IS NULL AND start_token_expires_at IS NULL)`
- Check `ck_wa_submitted_provider_id` — `CHECK (state <> 'SUBMITTED'::wa_state OR provider_message_id IS NOT NULL AND btrim(provider_message_id::text) <> ''::text)`
- Check `ck_wa_task_message_recipient` — `CHECK ((kind <> ALL (ARRAY['TASK_START_PROMPT'::wa_kind, 'TASK_REMINDER'::wa_kind])) OR assignment_id IS NOT NULL AND employee_id IS NOT NULL)`
- Foreign key `fk_wa_assignment` — `FOREIGN KEY (company_id, task_id, assignment_id) REFERENCES task_assignments(company_id, task_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_company` — `FOREIGN KEY (company_id) REFERENCES companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_employee` — `FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_owner` — `FOREIGN KEY (company_id, owner_user_id) REFERENCES company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_related_message` — `FOREIGN KEY (company_id, related_message_id) REFERENCES whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_snapshot` — `FOREIGN KEY (company_id, report_snapshot_id) REFERENCES daily_report_snapshots(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Foreign key `fk_wa_task` — `FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- Primary key `whatsapp_messages_pkey` — `PRIMARY KEY (id)`
- Unique `uq_wa_company_id` — `UNIQUE (company_id, id)`

**Named NOT NULL constraints**

- `whatsapp_messages_attempt_count_not_null` — `NOT NULL attempt_count`
- `whatsapp_messages_available_at_not_null` — `NOT NULL available_at`
- `whatsapp_messages_company_id_not_null` — `NOT NULL company_id`
- `whatsapp_messages_content_not_null` — `NOT NULL content`
- `whatsapp_messages_created_at_not_null` — `NOT NULL created_at`
- `whatsapp_messages_direction_not_null` — `NOT NULL direction`
- `whatsapp_messages_id_not_null` — `NOT NULL id`
- `whatsapp_messages_kind_not_null` — `NOT NULL kind`
- `whatsapp_messages_provider_channel_id_not_null` — `NOT NULL provider_channel_id`
- `whatsapp_messages_state_not_null` — `NOT NULL state`
- `whatsapp_messages_updated_at_not_null` — `NOT NULL updated_at`

**Indexes**

- `ix_wa_company_activity` — `CREATE INDEX ix_wa_company_activity ON public.whatsapp_messages USING btree (company_id, created_at DESC, id)`
- `ix_wa_employee_activity` — `CREATE INDEX ix_wa_employee_activity ON public.whatsapp_messages USING btree (company_id, employee_id, created_at DESC, id) WHERE (employee_id IS NOT NULL)`
- `ix_wa_expired_lease` — `CREATE INDEX ix_wa_expired_lease ON public.whatsapp_messages USING btree (company_id, lease_until, id) WHERE (state = ANY (ARRAY['PROCESSING'::wa_state, 'SENDING'::wa_state]))`
- `ix_wa_owner_actor` — `CREATE INDEX ix_wa_owner_actor ON public.whatsapp_messages USING btree (company_id, owner_user_id) WHERE (owner_user_id IS NOT NULL)`
- `ix_wa_ready` — `CREATE INDEX ix_wa_ready ON public.whatsapp_messages USING btree (company_id, available_at, id) WHERE (state = ANY (ARRAY['RECEIVED'::wa_state, 'QUEUED'::wa_state]))`
- `ix_wa_related` — `CREATE INDEX ix_wa_related ON public.whatsapp_messages USING btree (company_id, related_message_id) WHERE (related_message_id IS NOT NULL)`
- `ix_wa_snapshot` — `CREATE INDEX ix_wa_snapshot ON public.whatsapp_messages USING btree (company_id, report_snapshot_id) WHERE (report_snapshot_id IS NOT NULL)`
- `ix_wa_task_activity` — `CREATE INDEX ix_wa_task_activity ON public.whatsapp_messages USING btree (company_id, task_id, assignment_id, created_at DESC) WHERE (task_id IS NOT NULL)`
- `uq_wa_company_id` — `CREATE UNIQUE INDEX uq_wa_company_id ON public.whatsapp_messages USING btree (company_id, id)`
- `uq_wa_inbound_event` — `CREATE UNIQUE INDEX uq_wa_inbound_event ON public.whatsapp_messages USING btree (provider_channel_id, inbound_event_key) WHERE (direction = 'INBOUND'::wa_direction)`
- `uq_wa_outbound_intent` — `CREATE UNIQUE INDEX uq_wa_outbound_intent ON public.whatsapp_messages USING btree (company_id, outbound_intent_key) WHERE (direction = 'OUTBOUND'::wa_direction)`
- `uq_wa_outbound_provider_id` — `CREATE UNIQUE INDEX uq_wa_outbound_provider_id ON public.whatsapp_messages USING btree (provider_channel_id, provider_message_id) WHERE ((direction = 'OUTBOUND'::wa_direction) AND (provider_message_id IS NOT NULL))`
- `uq_wa_start_token` — `CREATE UNIQUE INDEX uq_wa_start_token ON public.whatsapp_messages USING btree (start_token_hash) WHERE (start_token_hash IS NOT NULL)`
- `whatsapp_messages_pkey` — `CREATE UNIQUE INDEX whatsapp_messages_pkey ON public.whatsapp_messages USING btree (id)`

### Public routine and catalog scope

- `public.provision_company(owner_id uuid, owner_version integer, company_name text, company_description text, department_names text[], active boolean, preferred_prefix text)` is `SECURITY DEFINER`, owned by `neondb_owner`, with PUBLIC execution revoked. The function validates the active Owner and transaction-local user setting. [Function DDL](../backend/archive/migrations/1795055400014-AddTenantPolicies.ts#L53)
- Catalog inspection found zero row policies and zero DDL event triggers. Role and schema ACL findings appear in section 10.

## Appendix B — Migration ledger

The 34 names below match the 34 registry entries available to this exact Dev target, including the guarded migration outside the standard glob. All ledger IDs and timestamp prefixes were inspected in increasing order. The ledger does not carry separate application dates or file hashes.

| Ledger ID | Timestamp prefix | Applied migration and source |
|---:|---:|---|
| 1 | `1795055400001` | [CreateTypes1795055400001](../backend/archive/migrations/1795055400001-CreateTypes.ts) |
| 2 | `1795055400002` | [CreateUsers1795055400002](../backend/archive/migrations/1795055400002-CreateUsers.ts) |
| 3 | `1795055400003` | [CreateCompanies1795055400003](../backend/archive/migrations/1795055400003-CreateCompanies.ts) |
| 4 | `1795055400004` | [CreateDepartments1795055400004](../backend/archive/migrations/1795055400004-CreateDepartments.ts) |
| 5 | `1795055400005` | [CreateEmployees1795055400005](../backend/archive/migrations/1795055400005-CreateEmployees.ts) |
| 6 | `1795055400006` | [CreateCompanyMemberships1795055400006](../backend/archive/migrations/1795055400006-CreateCompanyMemberships.ts) |
| 7 | `1795055400007` | [CreateTasks1795055400007](../backend/archive/migrations/1795055400007-CreateTasks.ts) |
| 8 | `1795055400008` | [CreateTaskAssignments1795055400008](../backend/archive/migrations/1795055400008-CreateTaskAssignments.ts) |
| 9 | `1795055400009` | [CreateDailyReportSnapshots1795055400009](../backend/archive/migrations/1795055400009-CreateDailyReportSnapshots.ts) |
| 10 | `1795055400010` | [CreateWhatsappMessages1795055400010](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts) |
| 11 | `1795055400011` | [LinkTaskOriginMessage1795055400011](../backend/archive/migrations/1795055400011-LinkTaskOriginMessage.ts) |
| 12 | `1795055400012` | [CreateTaskProgressUpdates1795055400012](../backend/archive/migrations/1795055400012-CreateTaskProgressUpdates.ts) |
| 13 | `1795055400013` | [CreateTaskReminderDeliveries1795055400013](../backend/archive/migrations/1795055400013-CreateTaskReminderDeliveries.ts) |
| 14 | `1795055400014` | [AddTenantPolicies1795055400014](../backend/archive/migrations/1795055400014-AddTenantPolicies.ts) |
| 15 | `1795055400015` | [AddTaskAssignedBy1795055400015](../backend/archive/migrations/1795055400015-AddTaskAssignedBy.ts) |
| 16 | `1795055400016` | [CreateRevokedWebSessions1795055400016](../backend/archive/migrations/1795055400016-CreateRevokedWebSessions.ts) |
| 17 | `1795055400017` | [AddSupervisorDepartments1795055400017](../backend/archive/migrations/1795055400017-AddSupervisorDepartments.ts) |
| 18 | `1795055400018` | [AddWebCompletionPhotos1795055400018](../backend/archive/migrations/1795055400018-AddWebCompletionPhotos.ts) |
| 19 | `1795055400019` | [CreateTaskAssistance1795055400019](../backend/archive/migrations/1795055400019-CreateTaskAssistance.ts) |
| 20 | `1795055400020` | [AddOrganizationStructure1795055400020](../backend/archive/migrations/1795055400020-AddOrganizationStructure.ts) |
| 21 | `1795055400021` | [AddTaskDepartments1795055400021](../backend/archive/migrations/1795055400021-AddTaskDepartments.ts) |
| 22 | `1795055400022` | [AddTaskHistory1795055400022](../backend/archive/migrations/1795055400022-AddTaskHistory.ts) |
| 23 | `1795055400023` | [AddIncompleteTaskOutcome1795055400023](../backend/archive/migrations/1795055400023-AddIncompleteTaskOutcome.ts) |
| 24 | `1795055400024` | [AddOrganizationSubcategories1795055400024](../backend/archive/migrations/1795055400024-AddOrganizationSubcategories.ts) |
| 25 | `1795055400025` | [ExpandEmployeeDepartmentAssignments1795055400025](../backend/archive/migrations/1795055400025-ExpandEmployeeDepartmentAssignments.ts) |
| 26 | `1795055400026` | [ScopeDepartmentNamesToSubcategory1795055400026](../backend/archive/migrations/1795055400026-ScopeDepartmentNamesToSubcategory.ts) |
| 27 | `1795055400027` | [ConsolidateEmployeeDepartmentAssignments1795055400027](../backend/archive/migrations/1795055400027-ConsolidateEmployeeDepartmentAssignments.ts) |
| 28 | `1795055400028` | [RemoveOrganizationLocations1795055400028](../backend/archive/migrations/1795055400028-RemoveOrganizationLocations.ts) |
| 29 | `1795055400029` | [AddTaskPriority1795055400029](../backend/archive/migrations/1795055400029-AddTaskPriority.ts) |
| 30 | `1795055400030` | [AddTaskReferenceId1795055400030](../backend/archive/migrations/1795055400030-AddTaskReferenceId.ts) |
| 31 | `1795055400031` | [CreateWhatsappDashboardSessions1795055400031](../backend/archive/migrations/1795055400031-CreateWhatsappDashboardSessions.ts) |
| 32 | `1795055400032` | [RenameOrganizationSubcategories1795055400032](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts) |
| 33 | `1795055400033` | [StartPendingTaskAssignments1795055400033](../backend/archive/migrations/1795055400033-StartPendingTaskAssignments.ts) |
| 34 | `1795055400034` | [RemoveDevelopmentRowLevelSecurity1795055400034](../backend/archive/migrations/1795055400034-RemoveDevelopmentRowLevelSecurity.ts) |

Registered but absent from the ledger **0**. Ledger entries absent from the registry **0**.

## Appendix C — Active source reference index

These are code-search entry points for company headers, membership and department mappings, subcategory and shop terms, legacy location terms, and WhatsApp company prefixes. The search covered backend runtime modules and the seed, and frontend application source. Tests and historical migrations are documented separately. Line numbers identify matching source. Behavioral interpretation is in sections 4–6.

| File | Matching lines |
|---|---|
| [`backend/src/database/demo-seed.ts`](../backend/src/database/demo-seed.ts#L13) | 13, 19, 24, 36, 39, 45, 48, 58, 63, 75, 89, 91 |
| [`backend/src/modules/assistance/assistance.controller.ts`](../backend/src/modules/assistance/assistance.controller.ts#L36) | 36, 46, 57, 67, 78 |
| [`backend/src/modules/assistance/assistance.service.ts`](../backend/src/modules/assistance/assistance.service.ts#L33) | 33, 66, 78, 79, 82, 87, 123 |
| [`backend/src/modules/auth/auth.controller.ts`](../backend/src/modules/auth/auth.controller.ts#L20) | 20 |
| [`backend/src/modules/company/company.service.ts`](../backend/src/modules/company/company.service.ts#L17) | 17, 82, 108, 143, 157, 162, 165, 167, 202, 238, 265, 372, 379, 441, 465 |
| [`backend/src/modules/company/organization-placements.ts`](../backend/src/modules/company/organization-placements.ts#L34) | 34, 39 |
| [`backend/src/modules/company/organization.controller.ts`](../backend/src/modules/company/organization.controller.ts#L29) | 29, 32, 34, 37, 38, 41, 42, 44, 47, 48, 51, 59, 63, 64, 67, 76 |
| [`backend/src/modules/company/organization.service.ts`](../backend/src/modules/company/organization.service.ts#L69) | 69, 77, 84, 93, 97, 101, 111, 115, 121, 134, 137, 152, 158, 160, 165, 166, 178, 180, 183, 185, 203, 205, 242, 260, 272, 300, 306 |
| [`backend/src/modules/core/core.service.ts`](../backend/src/modules/core/core.service.ts#L141) | 141, 191, 214 |
| [`backend/src/modules/core/supervisor-scope.ts`](../backend/src/modules/core/supervisor-scope.ts#L4) | 4, 9, 20 |
| [`backend/src/modules/dashboard/dashboard.controller.ts`](../backend/src/modules/dashboard/dashboard.controller.ts#L12) | 12, 21 |
| [`backend/src/modules/dashboard/dashboard.service.ts`](../backend/src/modules/dashboard/dashboard.service.ts#L9) | 9, 39, 40, 54, 59, 110, 112, 115, 117, 124, 125, 135, 151, 152, 162, 166, 168, 169 |
| [`backend/src/modules/employee/employee.controller.ts`](../backend/src/modules/employee/employee.controller.ts#L19) | 19, 27, 35, 43 |
| [`backend/src/modules/employee/employee.service.ts`](../backend/src/modules/employee/employee.service.ts#L56) | 56, 61, 68, 71, 74, 77, 84, 213, 215, 236, 275, 316, 336, 379, 386, 412, 418, 422 |
| [`backend/src/modules/report/daily-summary.ts`](../backend/src/modules/report/daily-summary.ts#L14) | 14, 73, 135, 137 |
| [`backend/src/modules/report/report.controller.ts`](../backend/src/modules/report/report.controller.ts#L11) | 11, 19 |
| [`backend/src/modules/task/task-forwarding.ts`](../backend/src/modules/task/task-forwarding.ts#L6) | 6 |
| [`backend/src/modules/task/task-history.ts`](../backend/src/modules/task/task-history.ts#L30) | 30, 32 |
| [`backend/src/modules/task/task.controller.ts`](../backend/src/modules/task/task.controller.ts#L26) | 26, 36, 45, 55, 67, 77, 86, 106, 118, 129, 141 |
| [`backend/src/modules/task/task.service.ts`](../backend/src/modules/task/task.service.ts#L83) | 83, 402, 412, 427, 433, 437, 450, 579, 597, 601, 731, 735, 740, 943, 1204 |
| [`backend/src/modules/whatsapp/dashboard-session.ts`](../backend/src/modules/whatsapp/dashboard-session.ts#L26) | 26, 37 |
| [`backend/src/modules/whatsapp/meta-whatsapp.client.ts`](../backend/src/modules/whatsapp/meta-whatsapp.client.ts#L42) | 42 |
| [`backend/src/modules/whatsapp/task-command.ts`](../backend/src/modules/whatsapp/task-command.ts#L5) | 5, 56 |
| [`backend/src/modules/whatsapp/whatsapp-dashboard-access.service.ts`](../backend/src/modules/whatsapp/whatsapp-dashboard-access.service.ts#L34) | 34 |
| [`backend/src/modules/whatsapp/whatsapp-dashboard-message.service.ts`](../backend/src/modules/whatsapp/whatsapp-dashboard-message.service.ts#L208) | 208, 251, 257, 317 |
| [`backend/src/modules/whatsapp/whatsapp-dashboard-navigation-view.service.ts`](../backend/src/modules/whatsapp/whatsapp-dashboard-navigation-view.service.ts#L55) | 55, 140 |
| [`backend/src/modules/whatsapp/whatsapp-dashboard-navigation.service.ts`](../backend/src/modules/whatsapp/whatsapp-dashboard-navigation.service.ts#L312) | 312, 321, 364, 366, 390, 440, 448, 452, 506, 509, 510 |
| [`backend/src/modules/whatsapp/whatsapp-dashboard.service.ts`](../backend/src/modules/whatsapp/whatsapp-dashboard.service.ts#L30) | 30, 42, 43, 151, 162, 165, 173, 180, 182, 204, 206, 210, 222, 224, 229, 230, 240, 302, 304, 305, 434, 435, 439, 443, 447, 450, 452, 456, 457, 480, 481, 482, 483, 491, 500, 509, 515, 526, 533 |
| [`backend/src/modules/whatsapp/whatsapp-task.service.ts`](../backend/src/modules/whatsapp/whatsapp-task.service.ts#L52) | 52, 53, 380, 507, 535, 544, 572, 576, 579, 581, 584, 587 |
| [`frontend/src/app/assistance/assistance-api.ts`](../frontend/src/app/assistance/assistance-api.ts#L16) | 16, 53 |
| [`frontend/src/app/assistance/AssistanceThread.tsx`](../frontend/src/app/assistance/AssistanceThread.tsx#L103) | 103, 104 |
| [`frontend/src/app/assistance/task-description.ts`](../frontend/src/app/assistance/task-description.ts#L3) | 3, 5, 7, 10 |
| [`frontend/src/app/companies/company-types.ts`](../frontend/src/app/companies/company-types.ts#L10) | 10 |
| [`frontend/src/app/companies/company-workspace.tsx`](../frontend/src/app/companies/company-workspace.tsx#L44) | 44 |
| [`frontend/src/app/companies/organization-api.ts`](../frontend/src/app/companies/organization-api.ts#L6) | 6, 7, 10, 13, 15 |
| [`frontend/src/app/companies/OrganizationEditor.tsx`](../frontend/src/app/companies/OrganizationEditor.tsx#L24) | 24, 27, 44, 52, 173, 220, 261, 283, 298, 417, 425, 557, 577, 723 |
| [`frontend/src/app/companies/page.tsx`](../frontend/src/app/companies/page.tsx#L15) | 15, 91, 92, 94, 97, 98, 173, 176 |
| [`frontend/src/app/daily-reports/page.tsx`](../frontend/src/app/daily-reports/page.tsx#L64) | 64, 144, 145 |
| [`frontend/src/app/dashboard/AdminDashboard.tsx`](../frontend/src/app/dashboard/AdminDashboard.tsx#L154) | 154 |
| [`frontend/src/app/dashboard/OrganizationOverview.tsx`](../frontend/src/app/dashboard/OrganizationOverview.tsx#L12) | 12, 32, 36, 93 |
| [`frontend/src/app/dashboard/types.ts`](../frontend/src/app/dashboard/types.ts#L68) | 68 |
| [`frontend/src/app/employees/[id]/page.tsx`](../frontend/src/app/employees/[id]/page.tsx#L233) | 233 |
| [`frontend/src/app/employees/EmployeeEditor.tsx`](../frontend/src/app/employees/EmployeeEditor.tsx#L158) | 158, 353, 365 |
| [`frontend/src/app/employees/EmployeeOrganizationFields.tsx`](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L5) | 5, 15, 51, 137 |
| [`frontend/src/app/employees/page.tsx`](../frontend/src/app/employees/page.tsx#L129) | 129, 130, 133, 134, 135, 256, 462 |
| [`frontend/src/app/employees/team-directory.ts`](../frontend/src/app/employees/team-directory.ts#L59) | 59, 79, 81, 82, 101 |
| [`frontend/src/app/lib/api-transport.ts`](../frontend/src/app/lib/api-transport.ts#L44) | 44 |
| [`frontend/src/app/lib/api.ts`](../frontend/src/app/lib/api.ts#L23) | 23, 50, 60 |
| [`frontend/src/app/lib/employee-detail-requests.ts`](../frontend/src/app/lib/employee-detail-requests.ts#L13) | 13 |
| [`frontend/src/app/tasks/page.tsx`](../frontend/src/app/tasks/page.tsx#L105) | 105 |
| [`frontend/src/app/tasks/TaskDepartmentField.tsx`](../frontend/src/app/tasks/TaskDepartmentField.tsx#L1) | 1, 19 |
| [`frontend/src/app/tasks/TaskEditor.tsx`](../frontend/src/app/tasks/TaskEditor.tsx#L149) | 149 |
| [`frontend/src/app/tasks/TaskForwardDialog.tsx`](../frontend/src/app/tasks/TaskForwardDialog.tsx#L93) | 93, 134 |
