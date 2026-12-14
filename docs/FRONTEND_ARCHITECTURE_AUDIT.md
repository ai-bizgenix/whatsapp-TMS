# TMS Frontend Architecture and Data-Contract Audit

This historical audit records the architecture and source references at its snapshot date. See the [active database baseline](TMS_MIGRATION_BASELINE.md) for current migration operations.

**Source audit · 4 December 2026**

## 1. Scope and how to use this report

This audit covers the current Next.js frontend, its role gates and navigation, screen states, forms, endpoint consumers, rendered fields and the order in which they read or change data. It cross-checks the current NestJS controllers and service rules where the frontend relies on server authorization or side effects. Section 11 maps UI fields to the relationships and data that a backend must provide. Appendix B includes the exact named frontend response and form type declarations relevant to this contract.

- **Verified** refers to current source and test definitions. Conditional behavior includes the condition stated in code.
- **Contract** means a shape or behavior consumed by the current frontend, including its error cases. SQL column names can differ from JSON fields.
- **Design implication** identifies a dependency to preserve or a decision to make in a future backend/database design. It does not approve a change.

The audit inspected 92 files in `frontend/src`, including 20 page entry points (18 screens and two redirects), 12 static form elements across 11 files, and controls implemented without an HTML form. It also inspected project configuration, startup scripts and test sources. Browser rendering, live permissions, external provider delivery and database state were outside this source audit. No application code, config, API, or database was changed.

### Important findings

1. The frontend supports three roles, `ADMIN`, `SUPERVISOR`, and `EMPLOYEE`. `ADMIN` is often shown as **Owner** in workspace chrome and **Admin** in team forms. The company is the tenant boundary. Shop/site text is department placement context.
2. Task work flows through different identities. An Admin can assign to a Supervisor or Employee. A Supervisor can assign eligible department employees and can also forward an eligible Admin-assigned task. Forwarding preserves the Supervisor's original work and produces a separate Employee assignment. Progress and completion belong to the acting assignee's assignment.
3. Several screens consume derived DTOs, including company workload groups, current assignee badges, permissions, event history and notifications. Treat them as API projections. Raw task or employee tables alone would not satisfy the UI.
4. The current web task editor and progress composer do not render quantity inputs or send a manual STARTED action. Compatibility for historical STARTED events and server-supported quantity fields is a separate backend concern.

## 2. Application structure and routes

### Stack and entry points

| Area | Verified implementation |
|---|---|
| Frontend runtime | Next.js **16.2.2** App Router, React **19.2.4**, TypeScript and Tailwind CSS 4. The lockfile and `frontend/package.json` own versions. Formik and Yup are used for login. Heroicons and the local `WorkspaceIcon` provide icons. React Hot Toast is wrapped by the app toaster. [Manifest](../frontend/package.json#L3), [Login validation](../frontend/src/app/auth/login/page.tsx#L19), [Toaster](../frontend/src/app/lib/customToast.tsx#L1) |
| Root layout | Sets app metadata, English language, the device-width viewport, globals, toaster, `SessionBoundary` and URL-based route loading overlay. `app/loading.tsx` renders the branded route fallback. `/` redirects to sign-in, and an already valid session on the login screen goes to the correct role landing page. [Layout](../frontend/src/app/layout.tsx#L1), [Root redirect](../frontend/src/app/page.tsx#L1), [Session boundary](../frontend/src/components/SessionBoundary.tsx#L62) |
| Styles and shared primitives | `globals.css` defines semantic workspace variables, system UI fonts led by Segoe UI, breakpoints, touch/field styles, navigation and motion preferences. Tasks, Team and Admin dashboard add CSS modules. Shared header, loading, icon, pagination and team header components keep repeated UI structure consistent. [Global CSS](../frontend/src/app/globals.css#L1), [Task styles](../frontend/src/app/tasks/tasks.module.css), [Team styles](../frontend/src/app/employees/team-directory.module.css), [Dashboard styles](../frontend/src/app/dashboard/admin-dashboard.module.css), [Pagination](../frontend/src/components/PaginationBar.tsx#L1) |
| Deployment and API rewrite | `NEXT_PUBLIC_API_BASE` takes precedence, then `NEXT_PUBLIC_API_URL`, then `/api`. Next proxies `/api/:path*` to the server-only `TMS_API_UPSTREAM` override or the backend `PORT` from `backend/.env`, defaulting to loopback port 5010. The frontend port loader uses its own process-level or file port, falling back to 3010. An isolated test configuration requires a network guard and same-origin browser API routing. Inspection used config source and `.env.example` only. [Browser base](../frontend/src/app/lib/api.ts#L7), [Next rewrite](../frontend/next.config.ts#L8), [Default upstream](../frontend/api-upstream.ts#L4), [Local port loader](../frontend/scripts/load-port.mjs#L1), [Isolation guard](../frontend/isolation.config.ts#L3) |
| Shared loading and state | Page controllers own request and form state. `useLatestRequest` and `createRequestSequence` prevent old responses from publishing. Several components also abort on cleanup. `RouteLoadingOverlay` uses route/path and query identity rather than keeping a global request count. Local filters and state may reset on company or account change. [Requests](../frontend/src/app/lib/useLatestRequest.ts#L1), [Route tracker](../frontend/src/app/lib/navigation-state.ts#L21), [Overlay](../frontend/src/components/RouteLoadingOverlay.tsx#L1) |

### Full route inventory

Here **Owner** means `ADMIN`. A route can be reachable while the actions within it are gated more narrowly.

| Frontend URL | Reachable role | Page responsibility |
|---|---|---|
| `/` | Public | Redirects to `/auth/login`. [Page](../frontend/src/app/page.tsx) |
| `/auth/login` | Public | Sign-in form, redirects valid sessions. [Page](../frontend/src/app/auth/login/page.tsx) |
| `/dashboard` | Owner, Supervisor | Company workload for Owner. Personal/team workload and organization overview for Supervisor. [Page](../frontend/src/app/dashboard/page.tsx) |
| `/tasks` | All three | Role-specific task list, detail via `taskId` query, scoped actions. [Page](../frontend/src/app/tasks/page.tsx) |
| `/tasks/new` | Owner, Supervisor | Task creation, with role-eligible departments and recipients. [Page](../frontend/src/app/tasks/new/page.tsx) |
| `/tasks/[id]/edit` | All three route guards permit it | Shared task component. Management permissions control editing. Assigned members can use the task conversation and progress when eligible. [Page](../frontend/src/app/tasks/[id]/edit/page.tsx), [Workflow flags](../frontend/src/app/tasks/task-presentation.ts#L11) |
| `/assistance` | All three | Sent/received inbox and optional selected conversation. [Page](../frontend/src/app/assistance/page.tsx) |
| `/employees` | Owner, Supervisor | Team directory. Owner can see authorized multi-company team and Admin rows. Supervisor uses its scoped roster. [Page](../frontend/src/app/employees/page.tsx) |
| `/employees/new` | Owner | Create Employee or Supervisor, or use Admin creation entry in this workflow. [Page](../frontend/src/app/employees/new/page.tsx) |
| `/employees/[id]` | Owner, Supervisor | Company-qualified team profile and related task/history view. [Page](../frontend/src/app/employees/[id]/page.tsx) |
| `/employees/[id]/edit` | Owner | Employee/Supervisor settings and placements. [Page](../frontend/src/app/employees/[id]/edit/page.tsx) |
| `/owners` | Owner | Redirects to Team's Admin view (`/employees?role=admin`). [Page](../frontend/src/app/owners/page.tsx) |
| `/owners/[id]` and `/owners/[id]/edit` | Owner | Direct Admin detail and edit surfaces shown through Team. [Details](../frontend/src/app/owners/[id]/page.tsx), [Edit](../frontend/src/app/owners/[id]/edit/page.tsx) |
| `/companies` | Owner | Company roster, details, organization, and add/edit entry points. [Page](../frontend/src/app/companies/page.tsx) |
| `/companies/new` and `/companies/[companyId]/edit` | Owner | Company details and organization editor. [Create](../frontend/src/app/companies/new/page.tsx), [Edit](../frontend/src/app/companies/[companyId]/edit/page.tsx) |
| `/daily-reports` | Owner | Company daily task summary and PDF export. [Page](../frontend/src/app/daily-reports/page.tsx) |
| `/activity` | Owner, Employee | WhatsApp logs, scoped differently by the backend for each role. [Page](../frontend/src/app/activity/page.tsx) |
| `/my-account` | All three | Self profile and password change. [Page](../frontend/src/app/my-account/page.tsx) |

The route list comes from page files, the role pathname gate and the server redirects. Shop/site selection lives inside organization and form screens. The checkout uses a Next rewrite and Nest routes for its API, with no frontend `route.ts`, middleware/proxy source, custom `error.tsx` or custom `not-found.tsx` observed. The application handles loading and API errors in its features and session boundary. Sign-in and authenticated password change are the current auth forms. [Role route rules](../frontend/src/app/lib/workspace.ts#L9), [Route selection](../frontend/src/app/lib/navigation-state.ts#L10), [Rewrite](../frontend/next.config.ts#L10)

## 3. Sidebar, role permissions and shell

### Visible sidebar order

| Role | Sidebar entries, in order | Default after sign-in |
|---|---|---|
| `ADMIN` (Owner) | Dashboard, Tasks, Assistance, Team, Companies, Daily Reports, WhatsApp Logs | `/dashboard` |
| `SUPERVISOR` | Dashboard, Tasks, Assistance, Team | `/dashboard` |
| `EMPLOYEE` | My Tasks, Assistance, WhatsApp Logs | `/tasks` |

One `DashboardSidebar` renders the list, filters it with the same route access functions, and renames Tasks for Employee. Desktop uses a collapsible rail at the `64rem` breakpoint and keeps rail state in the tab's running JS module. On mobile, a controlled drawer has dismiss backdrop, close, focus capture/restore and Escape. Topbar surfaces include company picker when the account can switch, Assistance bell, profile/role, My Account and Logout. Admin detail routes highlight Team. My Account and Logout are profile-menu actions. [Base sidebar items](../frontend/src/app/lib/workspace.ts#L29), [Sidebar rendering](../frontend/src/components/DashboardShell.tsx#L82), [Topbar](../frontend/src/components/DashboardShell.tsx#L225), [Section selection](../frontend/src/app/lib/navigation-state.ts#L10)

### Role-to-action crosswalk

| Capability | Owner/Admin | Supervisor | Employee |
|---|---|---|---|
| Company scope | Works across companies in authorized Owner membership. Selects a company for each task, employee, report or dashboard context. | Works through active team membership and department scope. May change authenticated company if multiple memberships. | Works through company-local employee identity. Can switch eligible memberships. |
| Task management | Create/edit company tasks and manage eligible assignees. Can see projected forwarded assignments and explicitly remove an eligible forwarded assignment. | Create/edit work within scope only where allowed. May forward eligible Admin-assigned work to an eligible Employee. Separately completes own assignment. | Read personal assigned work and update own eligible assignment. |
| Assistance | Can open allowed inbox/conversations and answer eligible requests. | Can answer requests in allowed scope and request help on eligible assigned work. | Can request help on eligible tasks and read/reply where participant workflow allows. |
| Team | Create/edit Employee, Supervisor, and Admin. View authorized contact fields and membership/placement controls. | View scoped Team and allowed profile/task information. UI hides Owner-only contact and edit controls. | No Team route. |
| Organization | Manage company form, central departments, shops/sites and their departments, and company memberships. | Read organization options where needed for task/roster actions. No company-management sidebar or writes. | Read task context in permitted screens. No organization writes. |
| Dashboard and reports | Admin workload, employee/department overview and daily report/PDF. | Supervisor workload and organization overview. No daily report page. | Own task page with Work/Done states, no dashboard or daily report page. |
| Notifications and logs | Assistance bell and authorized company WhatsApp activity. | Assistance bell, no activity page. | Assistance bell and scoped WhatsApp activity. |
| Account | View own authenticated account, change password and logout. | Same. | Same. |

**Trust boundary.** Client route gates and hidden buttons control presentation. A backend must independently verify account state, role, active company membership, department/employee scope, participant membership and task assignment relationships on each request. Task/edit and conversation data are particularly sensitive even when the URL itself is accessible. [Role helpers](../frontend/src/app/lib/roles.mjs#L1), [Route guards](../frontend/src/app/lib/workspace.ts#L9), [Task workflow](../frontend/src/app/tasks/task-presentation.ts#L11), [Server scope](../backend/src/modules/core/core.service.ts#L113), [Notification log access](../backend/src/modules/report/report.service.ts#L25)

## 4. Authentication, company context and data transport

### Session flow

1. The login form validates email and password, sends `POST /api/auth/login` without a saved bearer, and parses returned `data.access_token` and the profile. Invalid or incomplete profile data is rejected before publishing the session.
2. Browser persistence uses `localStorage['ems-session-v2']` with `{revision,token,user}`. The profile requires `id,name,email,roles` and may carry `companyId,companyName,memberships`. Each membership supplies `{companyId,companyName,employeeId}`. The parser accepts exactly one supported workspace role and validates company/membership consistency. The save/clear helpers expire the legacy `crm_token` cookie.
3. `SessionBoundary` revalidates on identity or pathname changes and runs refresh on focus, online and a 30-second timer. Stored data alone cannot render the protected workspace until verified. A verification failure presents a retry. A new revision remounts protected account state, and storage events synchronize other tabs.
4. `MemberCompanies` handles authenticated multi-company team profiles. Choosing another company calls `GET /auth/session` with its company UUID. The returned profile identifies the company-local employee for that membership. Tasks, Team and filters remount for the effective company.
5. Other task-manager sessions use `OwnerCompanies`, which reads authorized `/companies`, tracks the selected active company in session-keyed module memory, and provides a company revision so old requests cannot update a newly selected workspace. The provider name is an implementation name. A Supervisor with a single membership can also enter this provider branch. The actual role and membership govern authorization.
6. Logout awaits server revocation through `POST /auth/logout`, accepts an already invalid 401, then clears the same active session. Other logout failures show an error without treating revocation as complete.

[Login page](../frontend/src/app/auth/login/page.tsx#L19), [Login request](../frontend/src/app/lib/api.ts#L28), [Session record and parser](../frontend/src/app/lib/session-store.ts#L3), [Browser storage](../frontend/src/app/lib/auth.ts#L5), [Protected shell](../frontend/src/components/SessionBoundary.tsx#L27), [Company providers](../frontend/src/app/companies/company-workspace.tsx#L39), [Company selection revision](../frontend/src/app/lib/company-selection.ts#L1), [Logout orchestration](../frontend/src/app/lib/api-transport.ts#L20)

```mermaid
flowchart LR
  L["Login form"] -->|"POST auth/login"| B["Nest API validates account"]
  B -->|"Bearer and role profile"| S["Browser session store"]
  S -->|"GET auth/session"| V["SessionBoundary verifies"]
  V -->|"Authorized company"| W["Role workspace"]
  W -->|"Bearer + X-Company-Id where needed"| A["Scoped API"]
  A -->|"DTO, page, or blob"| W
  W -->|"Logout"| X["Server revocation and local clear"]
```

### HTTP mechanics and failure behavior

- `api.ts` defaults to the same-origin `/api` base. It adds a company header automatically for `/tasks`, `/employees`, `/dashboard` and `/reports` if the caller has not set one. Authenticated member company wins over the Owner selection. Organization uses a company in its path. Assistance supplies an explicit company header for known company resources, while inbox and notification aggregation omit it where designed. Company-scoped work must validate the header on the server even when the picker supplied it. [API wrapper](../frontend/src/app/lib/api.ts#L46), [Assistance wrapper](../frontend/src/app/assistance/assistance-api.ts#L51)
- `api-transport.ts` adds bearer and JSON content type by default, leaves multipart boundary handling to the browser, uses `cache:'no-store'`, and handles JSON, a 204 empty response or a protected blob. An active session or company change drops stale results. Numerous screen actions cancel stale requests before state publication. [Transport](../frontend/src/app/lib/api-transport.ts#L54), [Company revision check](../frontend/src/app/lib/api.ts#L57)
- A 401 on an ordinary resource can trigger a deduplicated `/auth/session` probe. Only a confirmed authentication failure for the same active session clears auth. Other failures surface as `ApiError` with status and a server message. This permits a backend to use 403 for authenticated permission failure, 409 for a state conflict and 400 for validation without causing a sign-out. [401 handling](../frontend/src/app/lib/api-transport.ts#L30), [Error parsing](../frontend/src/app/lib/api-transport.ts#L77)
- Role/path checks and session-specific stale-request guards keep the UI consistent. They cannot substitute for API-side data filters, server-derived action flags and authorization. [Role gates](../frontend/src/app/lib/workspace.ts#L9), [API scope enforcement](../backend/src/modules/core/core.service.ts#L158)

### Topbar, account and sign-in forms

| Control | Inputs and behavior | API and persisted data |
|---|---|---|
| Sign-in | Email required, valid format, up to 254 characters. Password required, up to 1024 characters. Both start blank and the eye button changes visibility. Field errors are tied to touched inputs. Duplicate submit is disabled. HTTP 400/401 uses invalid-credentials feedback and other failures use general sign-in feedback. | `POST /auth/login` sends `{email,password}`. Success needs a nonempty token and valid profile. Role/company context comes from the response. The password itself is never stored by the web form. [Form and validation](../frontend/src/app/auth/login/page.tsx#L18), [Request and storage](../frontend/src/app/lib/web-session.ts#L22) |
| My Account | Shows current name, email, role, and company label for Employee. It has a recover/refresh path when the profile is missing. This is a read-only account detail screen apart from the password form. | `GET /auth/session` reads the selected authenticated profile. [Profile read](../frontend/src/app/my-account/page.tsx#L24), [Account rows](../frontend/src/app/my-account/page.tsx#L69) |
| Change Password | Current password, new password minimum eight characters, and confirmation matching the new password. Field errors, visibility control, and disabled save while pending. Confirmation is a frontend check. | `POST /auth/change-password` sends only `{currentPassword,newPassword}`, with a 15-second deadline. `{success:true}` clears the session and requests sign-in again. Backend validation includes the new password's UTF-8 byte limit and increments auth version after change. [Password form](../frontend/src/app/my-account/ChangePassword.tsx#L10), [Password contract](../backend/src/modules/auth/credentials.ts#L27), [Backend write](../backend/src/modules/core/core.service.ts#L362) |
| Company selector | Active ID/name options. The topbar selector appears for multi-membership sessions. Additional compact or local selectors appear in task create, task list, reports, activity and Admin directory where that screen supports switching. One available company can be shown as text. | Team membership switching refreshes the session profile. Owner selection changes the company context for subsequent reads and writes. Selection state from the picker is separate from shop/department placement. [Company picker](../frontend/src/components/CompanyPicker.tsx#L6), [Topbar selection](../frontend/src/components/DashboardShell.tsx#L349), [Context provider](../frontend/src/app/companies/company-workspace.tsx#L39) |
| Assistance bell | Pulls unread count and recent previews when mounted, every 15 seconds while visible, when opened, and on the custom Assistance update event. Clicking a preview follows company/conversation IDs to the inbox. It shows empty or retry feedback. | `GET /assistance/notifications` is an authenticated account-wide pull. Preview DTO is `{id,companyId,conversationId,sender,taskTitle,preview}`, returned with `unread`. It tracks Assistance, including replies, separately from WhatsApp delivery logs. [Polling](../frontend/src/components/DashboardShell.tsx#L276), [Popup](../frontend/src/components/DashboardShell.tsx#L362), [Notification DTO](../frontend/src/app/assistance/assistance-api.ts#L32) |
| Logout and route transitions | Logout initiates a progress overlay. Escape and focus/outside events close applicable shell menus. Route-loading overlay is keyed to the latest path/query and resets on authentication changes and browser navigation. | `POST /auth/logout`, no JSON body, success can be 204. Network errors do not stand in for server revocation. Loader timers, dismiss state and selected tab do not require server storage. [Topbar logout](../frontend/src/components/DashboardShell.tsx#L227), [Loading tracker](../frontend/src/app/lib/navigation-state.ts#L21), [Logout transport](../frontend/src/app/lib/api-transport.ts#L20) |

## 5. Dashboards and workload flow

| View | Reads and state | Rendered data |
|---|---|---|
| Owner dashboard | Active companies from `GET /companies` are loaded into the company workspace. Dashboard issues `GET /dashboard/workload` with an explicit company header per active company, running at most four requests at a time and checking each returned company ID. Search filters company cards. Requests show partial/loading/error states rather than trusting an unfinished response. Clicking View tasks selects that company and opens Tasks. | All-company and per-company total, pending, ongoing, completed, overdue and due today. Workload per shop/site group, Central, optional Unassigned, and per-department rows. Totals sum the company summary objects. `CompanyWorkload` is `{companyId,stats,groups:[{id,name,stats,departments:[{id,name,stats}]}]}` and `stats` is `{total,counts:{PENDING,IN_PROGRESS,COMPLETED},overdue,dueToday}`. [Owner dashboard](../frontend/src/app/dashboard/AdminDashboard.tsx#L104), [Fan-out](../frontend/src/app/dashboard/AdminDashboard.tsx#L150), [Types](../frontend/src/app/dashboard/company-overview.ts#L15), [Concurrency](../frontend/src/app/dashboard/company-overview.ts#L64) |
| Owner employee statistics | Expanding an Employee stats section loads `GET /dashboard` for that company. The shared overview verifies `companyId`, handles retries and slices employee rows into groups of ten client-side. | Employee name and counts Pending, Ongoing, Done. Rows carry `id,name,pending,inProgress,completed` and may carry a subcategory label. [Employee stats detail](../frontend/src/app/dashboard/AdminDashboard.tsx#L104), [Overview component](../frontend/src/app/dashboard/OrganizationOverview.tsx#L58) |
| Supervisor dashboard | Reads unpaginated `GET /tasks` for the selected company with a 20-second timeout. Splits task rows into My assignments if `assignedEmployeeIds` contains the Supervisor's local employee ID, otherwise Team only if `canManage===true`. Loads organization overview independently from `GET /dashboard`. | Separate cards and counts for My assignments and Team. Status/deadline summaries derive from task state and due dates in IST. Lists show task, assigned names/assigner, status, priority/due/forwarding where present and open the task list deep link. Department table columns Department with optional shop label, Pending, Ongoing, Completed. The dashboard offers Assign task when the workflow permits. [Supervisor dashboard](../frontend/src/app/dashboard/SupervisorDashboard.tsx#L26), [Lane logic](../frontend/src/app/dashboard/supervisor-overview.ts#L3), [Deadline logic](../frontend/src/app/dashboard/company-overview.ts#L30), [Organization rows](../frontend/src/app/dashboard/OrganizationOverview.tsx#L9) |
| Employee | Landing is `/tasks`. | To do, Done and All use the employee's own assignment state. [Landing](../frontend/src/app/lib/workspace.ts#L24), [Task tabs](../frontend/src/app/tasks/page.tsx#L36) |

`GET /dashboard` should return company identity and authorized employee/department projection rows. `GET /dashboard/workload` should return a consistent time cut and group breakdown. Do not sum shared-group rows to derive company totals. If a task is visible to both Supervisor and team, the Supervisor's own lane wins. The frontend's due-date summary excludes completed tasks, separates overdue before counting remaining deadlines due today, and skips invalid or null due dates. [Counts](../frontend/src/app/dashboard/company-overview.ts#L30), [Server dashboard](../backend/src/modules/dashboard/dashboard.service.ts#L8)

## 6. Task management and progress

### Task list and task-detail surfaces

- **Role tabs.** Employee starts on **To do** with `openOnly=true`, with Done (`status=COMPLETED`) and All available. Supervisor has All tasks, Assigned to me (`work=mine`) and Team tasks (`work=team`). Owner uses the company task list.
- **Controls and request.** Search by task or reference trims and debounces 250 ms. The page sends `GET /tasks` with `page=1` and `perPage=25` by default. The shared picker offers 10/25/50/100. Due today uses an IST day key. Status and date period (day, month or four-digit year) sit in expandable manager filters and interact with Due today. Managers can filter assignment, and Owner also has supervisor and company filters. Department options use UUIDs from `GET /companies/:companyId/organization?scope=tasks`. Owner has legacy department-name fallback if organization data is unavailable. Manager filter rosters come from `GET /employees`. Refresh repeats the current query, filter changes reset paging, and stale requests are aborted or discarded.
- **Columns.** Serial, task title/reference/short description, department, assignment/assigner, status, priority, due date, and row actions. The manager view shows assigned employee names or Unassigned and assigner information. Employee cards show assigner under the task and omit the assignee column. Personal labels are To do, In progress, Done. Manager labels are Pending, Ongoing, Completed. Priority falls back to Medium when the display value is absent. Wide layouts render table-like rows. Narrow layouts stack metadata and use alternate compact actions.
- **Detail.** Manager title/edit links go to `/tasks/:id/edit`. Employee can expand inline conversation details. Dashboard links pass `taskId` to the list. The list selects a matching row or requests `GET /tasks/:id`, then highlights/focuses the result. The shared direct route can render an editable manager form, read-only details, or the acting assignee's conversation depending on permissions.
- **Output consumed.** `Task` includes `id,referenceId,title,description,type,status,priority,companyId,companyName,assignedEmployeeIds,assignedEmployees,dueDate` plus optional department, provenance names, creation date, policy flags `canManage,canForward,forwardedByMe` and `forwardedAssignments`. `assignedEmployees` holds local employee identity/name/role/activity. Forwarded groups identify `assignmentId` separately from `employeeId`. The page needs a consistent task projection and actor-specific flags from the API, with status applied to the current view and server-authorized scope.

[List state and query](../frontend/src/app/tasks/page.tsx#L29), [Deep link](../frontend/src/app/tasks/page.tsx#L131), [Row rendering](../frontend/src/app/tasks/page.tsx#L209), [Filters](../frontend/src/app/tasks/page.tsx#L325), [Responsive task CSS](../frontend/src/app/tasks/tasks.module.css#L69), [Detail route](../frontend/src/app/tasks/%5Bid%5D/edit/page.tsx), [Task type](../frontend/src/app/dashboard/types.ts#L23)

### Task editor and assignment/forwarding forms

| Workflow | Inputs and validation | Reads, writes and outcomes |
|---|---|---|
| Create task | Company when selection is needed, title required up to 255 characters, required due date, priority Low/Medium/High/Critical (Medium default), optional description up to 10,000 characters, optional department UUID, and at least one eligible assignee. Company and department are scope choices, not custom text. | `GET /employees` backs unplaced roster. Placed roster uses `GET /tasks/assignees?departmentId=`, plus `taskId` when editing. `POST /tasks` sends `{title,description,dueDate,priority,departmentId,assignedEmployeeIds}`. Saves only once per pending UI action and navigates to Tasks after success. |
| Batch create | Up to 20 tasks including the first. Extra items have their own title, description and priority. They share company, deadline, department and assignees. | `POST /tasks` with `{items:[drafts]}`. Backend returns IDs for the batch. Duplicate/unavailable input and failed requests keep the form available for correction. |
| Edit task | Same task fields for a manageable non-completed task. An existing department cannot be cleared by the selector. Assignee chooser keeps active and selected historical picks separate. It has name search, display/filter by department when unplaced, Owner role filter, edit-only Show selected and client paging of six. Changing department refreshes eligible roster and clears ordinary picks. | `GET /tasks/:id` and appropriate roster. `PATCH /tasks/:id` with the ordinary draft and applicable forwarding/reassignment fields. An unchanged date can preserve the existing due timestamp. `departmentId:null` signals unplaced on create. Do not assume null is a valid clear on edit. |
| Edit forwarded assignments (Owner) | Forwarded identities and removal controls display separately from ordinary assignees. Removal can be staged and undone. Changing department can make protected assignments incompatible and surface a warning. At least one eligible assignment after staged edits is needed for save in the UI. | Patch can send `removeForwardedAssignmentIds` for explicit assignment rows and `reassignEmployeeIds` for selected new employee IDs. On a 409, the Owner editor refetches current task and roster, preserves editable draft fields and reconciles protections rather than overwriting the backend state. |
| Supervisor forward dialog | Empty search initially lists eligible employees. Optional trimmed name search supports an @ prefix, up to 80 characters, with 200 ms debounce and a 15-second fetch timeout. Clicking a candidate submits the forward. Specific legacy blank-search validation falls back to the department roster and verifies eligible named candidates. Loading, retry and conflict feedback remain available. | `GET /tasks/:id/forward-candidates` accepts optional `q` and `page` and returns `{items:[{employeeId,name}],hasMore}`. `POST /tasks/:id/forward` sends `{employeeId}` and returns `{task,added}`. Updates the list projection after success, surfaces a forwarded badge, and hides the forward action after `forwardedByMe`. A forwarded employee ID is tenant-local. |

[Editor initialization](../frontend/src/app/tasks/TaskEditor.tsx#L28), [Roster and reset](../frontend/src/app/tasks/TaskEditor.tsx#L139), [Save and conflict](../frontend/src/app/tasks/TaskEditor.tsx#L198), [Forwarded fields](../frontend/src/app/tasks/TaskEditor.tsx#L282), [Editor form](../frontend/src/app/tasks/TaskEditor.tsx#L421), [Assignee chooser](../frontend/src/app/tasks/TaskEditor.tsx#L568), [Forward dialog](../frontend/src/app/tasks/TaskForwardDialog.tsx#L25), [Forward submit](../frontend/src/app/tasks/TaskForwardDialog.tsx#L132)

### Assignment data flow between roles

| From | To | How the UI and backend agree |
|---|---|---|
| Owner/Admin | Employee or Supervisor | Owner chooses an eligible local employee/roster ID. The server validates authorized company, actor and department and creates active assignment records. The recipient sees their work through the assignment relationship. |
| Supervisor | Employee | A Supervisor with task-management rights creates/assigns team tasks in supervised department scope. The recipient is a department-eligible Employee and own-role assignment visibility is distinct from manager visibility. |
| Admin-assigned Supervisor | Eligible Employee via forward | Server flags determine whether the Supervisor can forward. Valid forwarding creates a new linked Employee assignment and preserves the Supervisor's assignment, the original assigner, timestamps and history. A duplicate needs an idempotent outcome. The owner can audit forwarded rows and explicitly request permitted removal. |
| Acting Employee or Supervisor assignee | Same assignment and authorized viewers | On an ongoing own assignment, progress writes append evidence and can update status. Manager/team displays and reports reflect server-task rollup and assignment state. Account identity, actor IDs and local employee IDs are not interchangeable. |

```mermaid
flowchart LR
  O["Owner / Admin"] -->|"Assign to local employee ID"| E["Employee assignment"]
  O -->|"Assign to local supervisor ID"| S["Supervisor assignment"]
  S -->|"Eligible forward, preserve source"| F["Employee forwarded assignment"]
  M["Supervisor as manager"] -->|"Department-scoped assignment"| E
  E -->|"Own progress / completion"| P["Progress evidence and task rollup"]
  S -->|"Own progress / completion"| P
  F -->|"Own progress / completion"| P
  P --> D["Authorized task views, history, reports"]
```

Backend verification points for these role paths include accepted employee IDs, placement, active assignments, the shared automatic start writer and forwarding eligibility. [Frontend actions](../frontend/src/app/tasks/task-presentation.ts#L11), [Roster authorization](../backend/src/modules/task/task.service.ts#L563), [Assignment creation](../backend/src/modules/task/task.service.ts#L771), [Forward permissions](../backend/src/modules/task/task.service.ts#L930), [Progress update](../backend/src/modules/task/task.service.ts#L1393)

### Progress, completion evidence and history

- **Composer.** The route/inline conversation permits the acting assignee to submit only on their own `IN_PROGRESS` assignment. Send update requires a trimmed note up to 2,000 characters. Complete task submits immediately and accepts a blank note. Report incomplete expands a focused inline reason field, up to 2,000 characters with at least three Unicode letters/numbers and no disallowed control characters. Completion and incomplete can attach evidence. Save is disabled while submitting or preparing the photo. The editor and composer contain no quantity inputs, although current backend contracts can carry quantity information.
- **Wire.** `POST /tasks/:id/progress` sends `action`, `note`, optional `incompleteReason` and UUID `requestKey`. An outcome with evidence sends multipart `photo`. Send update uses JSON and keeps an attached photo available for a later outcome. Actions produced by current UI are `PROGRESS`, `INCOMPLETE` and `COMPLETED`. The request key is reused on an identical retry until success. The response replaces the affected task projection and refreshes updates. Incomplete leaves work in progress. The Employee To do view can hold the completed task open until navigation or collapse, then refresh and offer focus on Done.
- **Photo.** JPEG, PNG or WebP, nonempty, at most 2 MiB after preparation. Files already within the limit are used directly. Larger images use a browser canvas and JPEG conversion, at most 1600 pixels on the longest side, and reject if still too large. Object URLs are temporary. Existing evidence downloads through authorized `GET /tasks/:id/updates/:updateId/photo` as a blob.
- **History.** `GET /tasks/:id/updates?page&perPage` renders who/when/type, optional note/reason, quantity where present and evidence links. `GET /tasks/:id/assignment-history?page&perPage` renders actor, department and before/after assignees. Provenance labels include creator, original assigner and current assigner where available. Historical `STARTED` remains a supported display event. Existing backend STARTED compatibility is independent of the current manual actions.

[Composer and submit](../frontend/src/app/tasks/TaskConversation.tsx#L50), [Progress controls](../frontend/src/app/tasks/TaskConversation.tsx#L136), [Photo preparation](../frontend/src/app/tasks/completion-photo.ts#L1), [Event types](../frontend/src/app/tasks/TaskUpdates.tsx#L12), [History and evidence](../frontend/src/app/tasks/TaskUpdates.tsx#L53), [Progress controller](../backend/src/modules/task/task.controller.ts#L93)

## 7. Assistance workflow

### Who sends what to whom

A request follows the acting employee's active assignment to its actual `assigned_by_user_id`. The backend requires the assigner to have an active matching role and membership in the company. It does not pick an arbitrary supervisor, owner or first employee in the department.

| Existing assignment | Assistance caller | Recipient |
|---|---|---|
| Owner directly assigned the task to Employee | Assigned Employee | That assigning Owner |
| Supervisor created or forwarded the task to Employee | Assigned Employee | That assigning Supervisor |
| Owner assigned the task to Supervisor | Assigned Supervisor | That assigning Owner |

One request per task and requester is the server workflow. The recipient can post one reply on the existing conversation. The requester receives counterpart notification. If the assignment has no eligible assigner, request entry is unavailable. Participant scope is checked separately on conversation read, reply, and read-receipt. [Backend recipient query](../backend/src/modules/assistance/assistance.service.ts#L111), [Reply authorization](../backend/src/modules/assistance/assistance.service.ts#L395), [Notification creation](../backend/src/modules/assistance/assistance.service.ts#L446)

### Screens and forms

| Surface | Current UI and fields | Network flow |
|---|---|---|
| Task Assistance dialog | Available from an eligible assignee's task action. Shows existing requests, recipient name and a required trimmed Message up to 2,000 characters when a request can be sent. It chooses the first eligible recipient from the server list rather than a free recipient field. Pending/error/success states protect duplicate submits. | `GET /assistance/tasks/:taskId?page=` with task company returns recipient list, existing conversations and pagination. `POST /assistance/tasks/:taskId` sends `{message,recipientId}` when recipient is known. Response `{id,companyId}` becomes `/assistance?conversation=...&company=...`. [Task dialog](../frontend/src/app/assistance/TaskAssistance.tsx#L18), [Message validation](../frontend/src/app/assistance/AssistanceMessageForm.tsx#L14) |
| Assistance inbox | Owner sees received requests, Supervisor sees received and sent, Employee sees sent. Cards show task title/reference, company and thread counterpart/preview, reply state and updated timestamp. Server paging and empty/loading/retry states. Small screens use inbox-to-thread focus/return, large layouts can show both. | Account-wide `GET /assistance?page=...`. List result `{items,total,page,perPage}` uses per-row company IDs for selection and navigation. [Inbox](../frontend/src/app/assistance/page.tsx#L29), [Fetch](../frontend/src/app/assistance/page.tsx#L107), [Responsive inbox](../frontend/src/app/assistance/page.tsx#L140) |
| Thread and reply | Context panel displays company, shop/site or central, department, task ref/title/description. Messages show sender, own/requester direction, content and time. Eligible recipient can reply using the same message form. Older/newer history and read tracking work on the authorized conversation. | `GET /assistance/:conversationId?page=...` (initially requests latest via a large page number), returns conversation plus message page. `POST /assistance/:id/messages` sends `{message}` for the reply. `PATCH /assistance/:id/read` sends `{messageId}` for an incoming unread position. Thread operations set the conversation company explicitly. [Thread fetch, read and reply](../frontend/src/app/assistance/AssistanceThread.tsx#L24), [Thread rendering](../frontend/src/app/assistance/AssistanceThread.tsx#L91) |
| Unread and notification popup | Unread count plus previews from all authorized companies. Selecting a preview opens its conversation and company. Request/reply/read dispatch changes so shell refreshes. | `GET /assistance/notifications` and the `tms-assistance-notifications-changed` browser event. Server currently builds five recent previews separately from unread count. [Event/type](../frontend/src/app/assistance/assistance-api.ts#L32), [Bell polling](../frontend/src/components/DashboardShell.tsx#L276), [Server aggregation](../backend/src/modules/assistance/assistance.service.ts#L471) |

**Persistence implication.** Assistance needs stable conversation, company and task IDs, the requester and recipient identity, reply/read evidence, message creation timestamps and notification ownership. Shop and department display can be projected from task placement; routing comes from assignment provenance and participant authorization. A client notification count or an optimistic button state is not the authoritative conversation record.

## 8. Company, organization and Team forms

### Company directory and organization

**Data path.** Authorized `GET /companies` fills the workspace company collection. The directory filters and pages locally (5 default, 5/10/25). Cards show name, status, description, WhatsApp prefix and structure. Each visible card can load its own `GET /companies/:companyId/organization` for shop, central department and activity summaries. Company edits merge returned IDs/records into the provider, and the provider reconciles selection if an active company becomes inactive. [Company provider](../frontend/src/app/companies/company-workspace.tsx#L92), [Company card and filters](../frontend/src/app/companies/page.tsx#L146)

| Form/action | Fields, required rules and default | Wire contract and post-save behavior |
|---|---|---|
| Add company dialog and `/companies/new` | Company name required, trimmed for validation, up to 120. Description optional up to 500. Status Active by default, or Inactive. | `POST /companies` `{name,description,status}`. Uses returned `Company`. For active create, go to `/companies/:id/edit#organization`. For inactive, return/remain at company directory. Generated WhatsApp prefix is display data. |
| Edit company | The same Company name, Description and Status values are initialized from the selected UUID in the company list. Active company can show Structure. Mobile has details and structure sections. | `PATCH /companies/:id` same three fields. Status change reconciles active selection. Current form has no code editor, allows-shops flag editor, or submitted department array. |
| Add/rename shop/site | Name required, up to 120. A seeded `code` can be displayed next to name. Current form exposes no shop code or active toggle. | Organization base `/companies/:companyId/organization` plus `POST /subcategories` or `PATCH /subcategories/:subcategoryId`. Shared form sends `{name,active}`, with active defaulted since there is no shop toggle. Backend shop operations consume name. |
| Add/edit department | Name required up to 80. Edit can set Active or Inactive. Context selects either Central Department or a shop/site. Company without shop capability presents the central scope. | Under the organization base, `POST/PATCH /departments[/:departmentId]` for central or `POST/PATCH /subcategories/:subcategoryId/departments[/:departmentId]` for shop. Sends `{name,active}` and refreshes organization. |
| Move central department | Pick destination shop/site. Existing department identity is the subject. | `PATCH /subcategories/:destinationId/departments/:departmentId` under organization with `{}`. Refetch structure and present result. This changes placement of the old department rather than creating a new one. |
| Copy departments | Choose a same-company source shop/site and names among active source departments. Existing names are compared after normalization so duplicates can be skipped. Destination is the current organization context presented by the copy panel. | Sends sequential `POST` requests to the destination department endpoint, each `{name,active:true}`. Handles duplicate 409 as skipped, stops pending work for auth/permission failure, reports individual/partial results and refreshes structure. A copy creates distinct departments. |

[Company form](../frontend/src/app/companies/CompanyEditor.tsx#L57), [Company limits](../frontend/src/app/companies/company-types.ts#L14), [Company save](../frontend/src/app/companies/company-workspace.tsx#L133), [Add dialog](../frontend/src/app/companies/page.tsx#L328), [Organization form](../frontend/src/app/companies/OrganizationEditor.tsx#L62), [Move](../frontend/src/app/companies/OrganizationEditor.tsx#L163), [Organization write routing](../frontend/src/app/companies/OrganizationEditor.tsx#L710), [Copy form](../frontend/src/app/companies/CopyDepartments.tsx#L29)

**Expected data.** `Company` requires `id,name,description,status,whatsappPrefix,departments[]`. Organization separately returns optional `allowsSubcategories`, shop list `subcategories[{id,name,code?,departments}]` and `uncategorizedDepartments`. Department choices need stable UUIDs, a display name, and active status. A flat `Company.departments` array contains display strings and can collapse same-named departments. It cannot replace the organization response for assignments. [Company type](../frontend/src/app/companies/company-types.ts#L3), [Organization type](../frontend/src/app/companies/organization-api.ts#L6), [Backend summary projection](../backend/src/modules/company/company.service.ts#L89)

### Team list and person detail

- **Data path.** The directory requests unpaginated `GET /employees` for each selected or authorized active company with an explicit company header. Owner also requests `GET /owners`. It merges Admins who share relevant company IDs and keeps individual company-local personnel entries. Browse scope is one company or All companies. Owner defaults to all; Supervisor defaults to the current company. It sorts by name/ID and filters/slices the merged array client-side. Company and Owner role filtering have query-param representations; search and paging are local, 25 default.
- **Table/card fields.** Name/initials, Admin email where shown, role, active status, departments, shop/subcategory, company, optional Admin-only WhatsApp contact and verification, View, and Owner-only Edit. Owner searches name/contact/email. Supervisor searches by name. The server preserves the base DTO shape in Supervisor reads with blank phone and login/email strings, null verification and false login availability. Owner rows can present multiple companies and link through `/owners/:id`. Team employee links carry an explicit company ID. [Privacy projection](../backend/src/modules/employee/employee.service.ts#L45)
- **Detail reads.** Employee/Supervisor detail fetches `GET /employees` plus `GET /tasks?employeeIds=:id` in parallel using the same company header, locates the person locally, and filters tasks by company-local assigned IDs. This path currently does not call `GET /employees/:id`. Displays identity/role, company, department and assignments, Admin-only contact, counts, and small per-status task lists with title, reference, description, status, due date and details links.
- **Add menu.** Owner-only Team header offers Admin, Supervisor and Employee. Entry URLs carry role and selected company, or all-team context for return navigation. Admin editing is separated from the Employee/Supervisor editor.

[Directory load and filters](../frontend/src/app/employees/page.tsx#L194), [Directory rows](../frontend/src/app/employees/page.tsx#L64), [Team merge/types](../frontend/src/app/employees/team-directory.ts#L34), [Header](../frontend/src/components/TeamHeader.tsx#L5), [Detail reads](../frontend/src/app/lib/employee-detail-requests.ts#L6), [Employee profile](../frontend/src/app/employees/%5Bid%5D/page.tsx#L90), [Team role menu](../frontend/src/app/employees/new/page.tsx#L12)

### Employee and Supervisor write forms

| Field/group | Required, normalization and conditions |
|---|---|
| Name | Required after trim. The server also limits it to 120 characters. Same display value becomes the name in the employee DTO. |
| Company | Active company required to create. Edit uses the selected employee's company from route/context and shows it rather than moving that row to another company. |
| Role | Create uses the clicked Employee or Supervisor entry and `GET /meta` eligible roles, with Employee fallback. Edit role selector is available only as allowed and disabled for a shared account. People records use a role array on the wire with one selected role. Admin creation uses a separate form. |
| Employee department assignments | Optional shop/site group where enabled plus department choice. Add/remove selected department UUIDs. Central rows are available without a shop selection where appropriate. Multi-department choices are a roster. |
| Supervisor department assignments | Requires at least one supervised department. Uses explicit department UUIDs from organization data. Sends organization and supervised IDs where applicable instead of inferring an employee-to-shop membership. |
| WhatsApp number | Optional. Create accepts ten digits and normalizes to `+91`. Edit validates an international form or normalizes ten digits. The UI displays verification when returned; setting a phone does not mean the client sets verification. |
| Active | Boolean, defaults true on create. Drives enabled roster state. Server owns persisted activity and scope. |
| Enable login access | Sets `loginEnabled`. Supervisor creation/promotion requires login and the UI pre-enables/locks the control during that transition. |
| Login Email | Required when enabling login; normalized by the form. `email` compatibility field can derive from the login entry. The current screen does not have an independent displayed employee contact email form. |
| Login Password / Reset Password | Required when creating login access on create. Blank edit preserves existing password; optional value is sent on a reset with enabled login. Shared account login identity/credential fields are disabled. The separate `password` payload field derives from the login input. |

Create calls `POST /employees` and edit calls `PATCH /employees/:employeeId` with the company header. The draft uses `{name,email,phone,roles:[role],active,loginEnabled,loginEmail?,password?,organizationDepartmentIds?,supervisorOrganizationDepartmentIds?}`. Field omission versus an explicit empty placement list matters for editing. When creating a Supervisor, the form can populate both mapping lists. The backend validates company ownership and active placement. On success the UI returns to the relevant Team filter, and a successful self-deactivation clears auth. [Editor load](../frontend/src/app/employees/EmployeeEditor.tsx#L105), [Validation and wire](../frontend/src/app/employees/EmployeeEditor.tsx#L265), [Login section](../frontend/src/app/employees/EmployeeEditor.tsx#L641), [Placement widgets](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L29), [Backend employee writes](../backend/src/modules/employee/employee.service.ts#L141)

**Cross-company sharing.** An eligible login-bearing employee in edit mode can be shared by an Owner to another authorized active company. Input is target company and, for Supervisors, required target supervised department IDs. The same employee identity is represented through a new company-local employee/membership in the target while the global user account is reused. `POST /companies/:sourceId/organization/employees/:employeeId/memberships` sends `{companyId:targetId,supervisedDepartmentIds?}`. Success marks the shared state and asks the operator to configure target department assignments in that company. Shop placement is derived from departments and this action does not add employee-to-shop access. [Share UI](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L169), [Share server](../backend/src/modules/company/organization.service.ts#L217)

### Owner/Admin forms and data flow

| Action | Fields and guards | API and results |
|---|---|---|
| Create Admin from Team | Full name required up to 120, login email required up to 254, required ten-digit WhatsApp number normalized to `+91`, password required with 8–72 HTML character constraint, and at least one active company checkbox. Select both/all can select available companies. Default checks an initial matching company or the active selection. | `POST /owners` `{name,email,whatsappNumber,password,companyIds}`. Success toast and Team Admin filter. Backend creates a global Owner account with company memberships. |
| Read Admin profile | Shows full name, login email, WhatsApp number and verification, status and companies. Server supplies `canEdit` and `canChangeCompanies`. | `GET /owners/:ownerId`. Company intersection and permissions are enforced by the backend. |
| Edit Admin | Full name, login email, optional WhatsApp input with international normalization and maximum 32, and authorized company membership list when `canChangeCompanies`. Existing assigned inactive companies can still appear. No password or active-state switch in this form. | `PATCH /owners/:ownerId` `{name,email,whatsappNumber,companyIds?}`. If `reauthenticate:true` clears current auth and opens login, otherwise returns to Team. |

[Admin create form](../frontend/src/app/employees/AdminForm.tsx#L31), [Admin edit form](../frontend/src/app/owners/AdminDetails.tsx#L23), [Admin profile fetch](../frontend/src/app/owners/AdminDetails.tsx#L166), [Membership contracts](../backend/src/modules/company/company.controller.ts#L46)

### Organization and access handoffs

1. An Owner creates a company. The server establishes the company's first Owner membership together with the company record. The active company then appears in the authorized company collection.
2. The Owner configures central and shop-local departments using the organization editor. IDs from that structure feed all roster and task pickers.
3. The Owner creates an employee record, places it in department(s), and configures sign-in if applicable. Supervisor configuration establishes explicit supervised departments. A team login returns that account's company-local employee ID and membership options.
4. The Owner can invite another Admin by selecting companies. A separately authorized share operation can attach an existing Employee/Supervisor account to another company using separate company-local records. These are company access relationships, while department rosters determine who can manage or receive work.
5. After company selection, task/assistant/report requests use that scoped identity. The API must never transfer tenant authority solely from a client-selected company header or a shop label.

[Company provisioning](../backend/src/modules/company/company.service.ts#L486), [Employee placement writes](../backend/src/modules/employee/employee.service.ts#L141), [Team membership scope](../backend/src/modules/core/core.service.ts#L158)

## 9. Daily Reports and WhatsApp Logs

| Screen | Controls, inputs and fetch flow | Output and columns |
|---|---|---|
| Daily Reports · Owner | Select active company when available. Optional Start date and End date use ISO date strings, with End constrained to Start in the input. Optional Department is a UUID, qualified by shop label. Apply uses a draft snapshot, Reset returns to live backlog. Blank fields are omitted. Start alone is a one-day server interval. `GET /reports/daily-summary?startDate&endDate&departmentId` uses a company header and discards mismatched company response. | Company/department/period, generated IST timestamp, total open tasks, historical context messaging, and **Employee, Open, Completed** columns. Response `{generatedAt,totalPendingTasks,companyId,companyName,departments:[{id,name,subcategoryName}],period:{startDate,endDate} or null,departmentName,employeeTaskBreakdown:[{employeeId,employeeName,pending,completed}]}`. Export draws the currently applied report to browser canvas/JPEG and downloads a PDF Blob, without a backend export request. Export is disabled when filters are unapplied. [Fetch and draft](../frontend/src/app/daily-reports/page.tsx#L35), [Report form](../frontend/src/app/daily-reports/page.tsx#L132), [DTO](../frontend/src/app/dashboard/types.ts#L63), [PDF](../frontend/src/app/daily-reports/report-pdf.ts#L60), [Server date rule](../backend/src/modules/report/daily-summary.ts#L38) |
| WhatsApp Logs · Owner and Employee | Read-only `/activity` scoped to the selected company. `GET /reports/notification-logs?page&perPage`, initial page size 25 and shared page-size options. Out-of-range pages clamp, retry re-reads, and authentication failure redirects when confirmed. Backend lets Owner read company-wide rows and Employee read their own local employee rows. Supervisor is denied. | Category, direction, summary or error state, IST timestamp and log details. UI DTO `{id,category,message,status,direction,state,deliveryStatus,channel,recipientRoles,createdAt}`. Optional string labels `Task:`, `Assigned:`, `Sent to:` can be parsed, and roles can be displayed if returned. Current backend always returns channel WHATSAPP, uses the kind as summary text, and returns empty recipient roles. Raw deliveryStatus and provider payload are not displayed. Frontend filters to WHATSAPP but keeps server totals. There is no provider send, retry, message-compose or configuration form. [Log row and query](../frontend/src/app/activity/page.tsx#L26), [Log DTO](../frontend/src/app/dashboard/types.ts#L50), [Server projection](../backend/src/modules/report/report.service.ts#L25) |

Dashboard and Daily Reports totals can legitimately differ. Reports use applied company/date/department scope and server cutoff rules, with historical evidence and unknown placements. Dashboard workload is current operational grouping. Keep exact counts, timestamps, task/assignment distinctions and nullable department projection available to both contracts. [Historical computations](../backend/src/modules/report/daily-summary.ts#L49), [Company workload](../backend/src/modules/dashboard/dashboard.service.ts#L99)

## 10. Named API inventory

This registry counts unique method and path pairs in active frontend consumers. All routes below sit under the configured API base, normally `/api`. `:id` means the resource's UUID. A company header means `X-Company-Id`, which the API must treat as a requested scope and verify. Successful JSON bodies are generally direct resources. Login is a nested `data` envelope, list response envelopes differ from unpaginated arrays, and evidence is binary.

| # | Method and path | Current inputs, minimum consumed output and scope |
|---:|---|---|
| 1 | `POST /auth/login` | `{email,password}`, public. `{message,data:{access_token,...SessionUser}}`. |
| 2 | `GET /auth/session` | Bearer and optional requested company. Direct `SessionUser`. Used for hydration, login recovery, company switch and auth probes. |
| 3 | `POST /auth/logout` | Bearer, empty body. No-content success. |
| 4 | `POST /auth/change-password` | `{currentPassword,newPassword}` → `{success:true}`. |
| 5 | `GET /companies` | Bearer, authorized company array. Counts/filtering and selected company rely on it. |
| 6 | `POST /companies` | Owner draft `{name,description,status}` → returned company. |
| 7 | `PATCH /companies/:companyId` | Same Company draft for exact company ID → returned company. |
| 8 | `GET /companies/:companyId/organization` | Company path, optionally `scope=tasks` → organization tree/central list. |
| 9 | `POST /companies/:companyId/organization/subcategories` | Shop name form → created shop ID/data, followed by organization refresh. |
| 10 | `PATCH /companies/:companyId/organization/subcategories/:subcategoryId` | Shop rename form → shop ID/data, then refresh. |
| 11 | `POST /companies/:companyId/organization/departments` | Central `{name,active}` → department data then refresh. |
| 12 | `PATCH /companies/:companyId/organization/departments/:departmentId` | Central department form → department data then refresh. |
| 13 | `POST /companies/:companyId/organization/subcategories/:subcategoryId/departments` | Shop department form or copy row → department data then refresh. |
| 14 | `PATCH /companies/:companyId/organization/subcategories/:subcategoryId/departments/:departmentId` | Shop department form or central move with `{}` → department data then refresh. |
| 15 | `POST /companies/:companyId/organization/employees/:employeeId/memberships` | `{companyId:target,supervisedDepartmentIds?}`. Source company/local employee in path. UI uses success to mark shared status, backend returns target identity. |
| 16 | `GET /owners` | Authorized Admin account array, with company memberships. Used in Team merge. |
| 17 | `GET /owners/:ownerId` | Admin detail and edit permission flags. |
| 18 | `POST /owners` | Admin create `{name,email,whatsappNumber,password,companyIds}`. Success returns to Team. |
| 19 | `PATCH /owners/:ownerId` | Admin edit `{name,email,whatsappNumber,companyIds?}` → `{reauthenticate}`. |
| 20 | `GET /employees` | Company header. Unpaginated Employee array for roster, directory, detail lookup and filters. |
| 21 | `POST /employees` | Company header and Employee/Supervisor write in section 8. Success returns to Team. |
| 22 | `PATCH /employees/:employeeId` | Company header and Employee/Supervisor edit in section 8. Success returns to Team. |
| 23 | `GET /meta` | `{roles,taskTypes}`. Employee editor derives role options. |
| 24 | `GET /dashboard` | Explicit company header → `{companyId,departments,employees?}` overview rows. |
| 25 | `GET /dashboard/workload` | Explicit company header → `CompanyWorkload` counters and groups. |
| 26 | `GET /tasks` | Company header. Filters and pagination in section 6. Dashboards and employee profile also use array response without pagination. |
| 27 | `GET /tasks/assignees` | Company header, `departmentId` and optional `taskId` → eligible roster rows. Department roster is also the legacy forward browse fallback. |
| 28 | `GET /tasks/:taskId` | Company header and ID → full role-scoped `Task` including permitted forwarded assignment details. |
| 29 | `GET /tasks/:taskId/forward-candidates` | Company header, optional `q,page` → `{items:[{employeeId,name}],hasMore}`. |
| 30 | `POST /tasks/:taskId/forward` | Company header, `{employeeId}` → `{task,added}`. |
| 31 | `POST /tasks` | Company header, single TaskDraft or `{items:TaskDraft[]}`. UI navigates on success; server can return a task or batch IDs. |
| 32 | `PATCH /tasks/:taskId` | Company header, TaskDraft plus optional explicit forwarded removals/reassignment IDs. Edit relies on success/conflict behavior. |
| 33 | `POST /tasks/:taskId/progress` | Company header, JSON or multipart `{action,note,requestKey,incompleteReason?,photo?}` → updated `Task`. |
| 34 | `GET /tasks/:taskId/updates` | Company header and `page,perPage` → paged progress items, event action and evidence availability. |
| 35 | `GET /tasks/:taskId/assignment-history` | Company header and `page,perPage` → paged change snapshots and actor information. |
| 36 | `GET /tasks/:taskId/updates/:updateId/photo` | Company header → authorized binary image body. |
| 37 | `GET /assistance` | Bearer, optional page index → paginated participant inbox. Account-wide in current calls. |
| 38 | `GET /assistance/notifications` | Bearer → `{unread,previews}`. Account-wide in current calls. |
| 39 | `GET /assistance/tasks/:taskId` | Explicit company header, `page` → `{recipients,conversations,total,page,perPage}`. |
| 40 | `POST /assistance/tasks/:taskId` | Explicit company header, `{message,recipientId?}` → `{id,companyId}` conversation link. |
| 41 | `GET /assistance/:conversationId` | Conversation company header and `page` → conversation and paginated messages. |
| 42 | `POST /assistance/:conversationId/messages` | Conversation company header, `{message}`. UI re-reads thread on success. |
| 43 | `PATCH /assistance/:conversationId/read` | Conversation company header, `{messageId}`. Successful receipt has no response body. |
| 44 | `GET /reports/daily-summary` | Company header, optional `startDate,endDate,departmentId` → `DailyPendingSummary`. |
| 45 | `GET /reports/notification-logs` | Company header and `page,perPage` → paginated `NotificationLog` for permitted audience. |

Source route groups for the registry. [Auth](../backend/src/modules/auth/auth.controller.ts#L12), [Companies and owners](../backend/src/modules/company/company.controller.ts#L13), [Organization](../backend/src/modules/company/organization.controller.ts#L14), [Employees](../backend/src/modules/employee/employee.controller.ts#L13), [Meta](../backend/src/modules/meta/meta.controller.ts#L4), [Dashboard](../backend/src/modules/dashboard/dashboard.controller.ts#L4), [Tasks](../backend/src/modules/task/task.controller.ts#L19), [Assistance](../backend/src/modules/assistance/assistance.controller.ts#L16), [Reports](../backend/src/modules/report/report.controller.ts#L4)

**Backend routes without an active frontend caller found.** `GET /companies/:companyId` and `GET /employees/:employeeId` exist, but their current page consumers find the record from list reads. `GET /ems/health` is service readiness. `GET/POST /whatsapp/webhook` are provider endpoints. The browser also contains an Overview request helper that reads tasks/logs, with test imports only found in the checkout. Do not infer integration usage from controller presence alone. [Company detail selection](../frontend/src/app/companies/CompanyEditor.tsx#L283), [Employee detail loads](../frontend/src/app/lib/employee-detail-requests.ts#L6), [Health controller](../backend/src/modules/health/health.controller.ts#L4), [Webhook controller](../backend/src/modules/whatsapp/whatsapp.controller.ts#L86), [Overview helper](../frontend/src/app/lib/overview-requests.ts#L5)

## 11. Required fields and backend/database design crosswalk

The table distinguishes fields the UI expects from relationships the server must implement. Display aliases and counts belong in projections and can be derived. This is an inventory and guidance, with no schema approval.

| Contract area | Required or conditional fields the frontend needs | Persistent relationships and invariants to preserve |
|---|---|---|
| Session and authorization | Global account-backed bearer; `SessionUser{id,name,email,roles:[role],companyId?,companyName?,memberships?}`. Team membership entries include `companyId,companyName,employeeId`. For a selected Team context, returned profile ID must match the membership's company-local employee ID. `ADMIN` profile uses global identity. | Authenticated global user, credential verifier, role, active status and auth version. Tenant membership must validate company and role and bind employee where applicable. Session revocation fingerprint/expiry. Password and bearer secrets must stay out of other DTOs. [Session parser](../frontend/src/app/lib/session-store.ts#L40), [Server scope/profile](../backend/src/modules/core/core.service.ts#L113), [Revocation](../backend/src/modules/core/core.service.ts#L347) |
| Companies | Stable `id`, display `name`, description, active/inactive `status`, generated/displayed `whatsappPrefix`, and legacy flat `departments[]`. | Company as tenant key, display and activity fields, unique company code where used, timezone and relationship to organization. Owner access is a separate membership, not a string in the company DTO. Flat names are derived. [Company type](../frontend/src/app/companies/company-types.ts#L3), [Company migration](../backend/archive/migrations/1795055400003-CreateCompanies.ts#L7), [Provisioning and code](../backend/src/modules/company/company.service.ts#L486) |
| Shops and departments | Organization capability, shop UUID/name/possibly null code, central and shop placement department options, department UUID/name/active state. A current `Placement` response has `departmentId,departmentName,subcategoryName?,active`. | Company owns departments and any shops. Current schema uses `subcategories` for shops and nullable `departments.subcategory_id` for central scope. Enforce same-company relationships and preserve stable department UUIDs. Shop display is not an account grant. [Organization types](../frontend/src/app/companies/organization-api.ts#L6), [Subcategory/schema rules](../backend/archive/migrations/1795055400032-RenameOrganizationSubcategories.ts#L15), [Department FK](../backend/archive/migrations/1795055400024-AddOrganizationSubcategories.ts#L30) |
| Team and Admin directory | Employee `id,name,email,phone,roles,active,companyId,companyName,department` with optional login flag/email, phone verification, scoped assignments and shared-account flags. Admin `id,name,email,whatsappNumber,role,active,companies[]` and profile permission flags. | Keep global account separate from a company-local employee and company membership. Store contact/verification and roster/state facts once in the appropriate entity. Role-scoped privacy removes contact fields from Supervisor views. Company variables, server edit flags and joined names are derived. [Employee DTO](../frontend/src/app/dashboard/types.ts#L3), [Team Admin type](../frontend/src/app/employees/team-directory.ts#L39), [Membership table](../backend/archive/migrations/1795055400006-CreateCompanyMemberships.ts#L7) |
| Employee and supervisor placements | Department roster UUIDs and labels. `organizationDepartmentIds` and `supervisorOrganizationDepartmentIds` write lists, not shop IDs. Legacy flat department name projections remain compatibility surfaces. | Junctions for employee–department and supervisor–department within a company. Validate active target departments and allow separate local placements if global user is shared. Avoid treating a department display label as a key. [Placement forms](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L29), [Backend placement validation](../backend/src/modules/company/organization-placements.ts#L5), [Supervisor relationships](../backend/archive/migrations/1795055400017-AddSupervisorDepartments.ts#L8) |
| Task core | `id,referenceId,title,description,type:'SIMPLE',status,priority,companyId,companyName,dueDate`, optional department UUID/name, creation timestamp, assigning/provenance names and joined assignees. Distinguish inactive/no assignee and missing department states. | `tasks` stores tenant, creator/assigner provenance, optional department FK, origin/reference, deadlines, lifecycle and timestamps. API type and joined names need not be physical columns. Keep company/department and deadline/date semantics independent from employee assignment state. [Task DTO](../frontend/src/app/dashboard/types.ts#L23), [Task origin and placement](../backend/archive/migrations/1795055400007-CreateTasks.ts#L7), [Task department](../backend/archive/migrations/1795055400021-AddTaskDepartments.ts#L6), [Reference](../backend/archive/migrations/1795055400030-AddTaskReferenceId.ts#L12) |
| Assignments and forwarding | `assignedEmployeeIds[]`, joined `assignedEmployees[]`, current actor flags, and for appropriate Owner details `forwardedAssignments[{assignmentId,employeeId,name}]`. IDs used in forwarded removal requests refer to assignment rows. `canManage`, `canForward`, and `forwardedByMe` come from server state and caller. | `task_assignments` joins a task, company-local employee, and assigning global user. Track assignment status, assignment/start/completion times and removal. Keep both source and resulting assignments for forwarding, with stable provenance. Current forward records source and forwarded assignment IDs in history metadata and adds a row rather than transferring the old row. Current viewer can see their assignment state while managers need the rollup. [Assignment DDL](../backend/archive/migrations/1795055400008-CreateTaskAssignments.ts#L7), [Task status projection](../backend/src/modules/task/task.service.ts#L335), [Forward history write](../backend/src/modules/task/task.service.ts#L1027) |
| Progress and photos | Progress items need `id,action,note,incompleteReason?,recordedAt,employeeName,hasPhoto,departmentName`. Requests carry unique request key for retries and optional evidence on outcomes. Photo endpoint needs authorized bytes and MIME type. | `task_progress_updates` references assignment/company, kind, actor, event and recording timestamps and idempotency key. It can carry evidence bytes/MIME and historical name/department/quantity fields required by other consumers. STARTED remains valid history. Preserve timestamp/facts from when progress occurred rather than rebuilding all history from current roster. [UI history types](../frontend/src/app/tasks/TaskUpdates.tsx#L12), [Progress schema](../backend/archive/migrations/1795055400012-CreateTaskProgressUpdates.ts#L7), [Photo fields](../backend/archive/migrations/1795055400018-AddWebCompletionPhotos.ts#L5) |
| Assignment history | `id,action,actorName,occurredAt,departmentName,previousAssignees:[{id,name}],newAssignees:[{id,name}]`. Frontend shows changed and legacy recorded cases. | Append-oriented `task_assignment_history` with task/company, actor/event time, previous/current department and assigned identities/snapshots. Historical display cannot depend solely on current employee names or current assignment roster. [UI history](../frontend/src/app/tasks/TaskUpdates.tsx#L25), [History schema](../backend/archive/migrations/1795055400022-AddTaskHistory.ts#L10) |
| Assistance requests and messages | Conversation, company, task IDs/reference/title/description, company and nullable organization labels, requester and recipient names, sent and replied flags, updated time. Message ID/sender/own/fromRequester/content/createdAt. | `assistance_conversations` links company, task, global requester and recipient. `assistance_messages` links sender and content; `assistance_notifications` links recipient/message and read timestamp. Validate actual assignee-to-assigner route, participant membership, one request per task/requester and one reply as enforced by the service. Never use display names to identify participants. [Assistance DTO](../frontend/src/app/assistance/assistance-api.ts#L6), [Underlying tables](../backend/archive/migrations/1795055400019-CreateTaskAssistance.ts#L12), [Recipient scope](../backend/src/modules/assistance/assistance.service.ts#L111) |
| Assistance notifications | Total unread integer and bounded preview list with notification ID, company, conversation ID, sender, task title and preview. | Derive from authorized notification/read state and message/conversation projections, scoped across eligible memberships. Persist per-recipient receipt state. [Bell response](../frontend/src/app/assistance/assistance-api.ts#L32), [Server projection](../backend/src/modules/assistance/assistance.service.ts#L471) |
| Dashboards, reports and lists | Company/group/department IDs and labels, counts by state, overdue/due today, per-employee counts. Daily report needs date period and snapshot generation time, optional department name and selectable UUIDs. Paged responses need `items,total,page,perPage` with stable ordering. | Keep precise task and assignment statuses, active ranges, evidence times and reference identity. Compute live and historical summaries from appropriate facts. Current historical SQL uses task `updated_at`, assignment time/status and completion evidence. Avoid routine structural edits that accidentally shift historical cutoff. Response counts, progress bars, completion %, array labels and flags are derived values. [Workload DTO](../frontend/src/app/dashboard/company-overview.ts#L15), [Daily report DTO](../frontend/src/app/dashboard/types.ts#L63), [Historical SQL](../backend/src/modules/report/daily-summary.ts#L82) |
| WhatsApp activity | Log ID, category, direction, display status/state, channel, message summary, created time and optional recipient roles. Current frontend also accepts `deliveryStatus` although it is not directly displayed. | Keep provider event ledger, tenant and optional employee/task linkage, direction/status and timestamp. Preserve dedupe and appropriate redaction independent of bell notifications and activity pages. No browser provider credential fields. [Notification DTO](../frontend/src/app/dashboard/types.ts#L50), [Ledger schema](../backend/archive/migrations/1795055400010-CreateWhatsappMessages.ts#L7), [Read projection](../backend/src/modules/report/report.service.ts#L25) |

### Logical relationships to preserve

```mermaid
erDiagram
  USER ||--o{ COMPANY_MEMBERSHIP : has
  COMPANY ||--o{ COMPANY_MEMBERSHIP : authorizes
  COMPANY ||--o{ EMPLOYEE : contains
  EMPLOYEE o|--o| COMPANY_MEMBERSHIP : binds_locally
  COMPANY ||--o{ SHOP : groups
  COMPANY ||--o{ DEPARTMENT : owns
  SHOP o|--o{ DEPARTMENT : optionally_places
  EMPLOYEE ||--o{ EMPLOYEE_DEPARTMENT : is_eligible_in
  DEPARTMENT ||--o{ EMPLOYEE_DEPARTMENT : has_roster
  COMPANY_MEMBERSHIP ||--o{ SUPERVISOR_DEPARTMENT : grants_scope
  DEPARTMENT ||--o{ SUPERVISOR_DEPARTMENT : is_supervised
  COMPANY ||--o{ TASK : owns
  DEPARTMENT o|--o{ TASK : optionally_places
  TASK ||--o{ TASK_ASSIGNMENT : assigns
  EMPLOYEE ||--o{ TASK_ASSIGNMENT : receives
  TASK_ASSIGNMENT ||--o{ TASK_PROGRESS : records
  TASK ||--o{ ASSIGNMENT_HISTORY : snapshots
  TASK ||--o{ ASSISTANCE_CONVERSATION : concerns
  ASSISTANCE_CONVERSATION ||--o{ ASSISTANCE_MESSAGE : contains
  ASSISTANCE_MESSAGE ||--o| ASSISTANCE_NOTIFICATION : notifies
```

This is a logical consumer model, with `SHOP` representing current `subcategories`. It does not propose new schema names or replace company-scoped foreign keys. Important implementation distinctions include:

- **Global and local IDs.** Login token subjects, actor/assigner, assistance participants and Owner IDs are global user identities. A task recipient selection uses a company-local employee ID. A request to remove a forwarded assignment uses the assignment ID. An organization selection uses a company-local department UUID. Preserve the different identity spaces across reports and history.
- **Historical and current state.** Store author/assignee provenance, assignment states, timestamps and snapshots. A viewer's Done or In progress tab can only be computed when the API has their assignment state. A dashboard manager can be looking at the same task's rollup. Never replace the distinction with a single status for every caller.
- **Display defaults and client-only state.** `SIMPLE`, labels/badge strings, formatted IST dates, placeholder company/department/shop labels, tab selection, debounce/poll timers, clipboard or dialogs, request-generation counters and the PDF blob are UI/projection concerns. Preserve actual dates and statuses, rather than saving presentation strings as authoritative data.
- **Data protection and retry.** All scope and privacy rules must survive direct API calls. Preserve 401/403 distinctions, meaningful validation and 409 conflict responses, verified-read pagination and idempotent progress/forwarding. Store only the credential verifier and needed revocation facts. Same-origin defaults and protected blob requests must keep bearer and company scope intact.

## 12. Test coverage and design checkpoints

### Source tests and limitations

| Area | Existing evidence |
|---|---|
| Auth and transport | `session.test.mjs` covers local profile validation, token/owner revision, revocation behavior, 401 probes and 403 handling, role gates and navigation/scoped requests. [Tests](../frontend/tests/session.test.mjs#L1) |
| Request freshness | `request-optimization.test.mjs` exercises stale cancellation and request helpers; `company-workspace.test.mjs` covers company selection and draft validation. Only test imports were found for current task-drafts and overview-requests helper exports. Those test helpers are not an active production workflow. [Optimization tests](../frontend/tests/request-optimization.test.mjs#L1), [Company tests](../frontend/tests/company-workspace.test.mjs#L1), [Helpers](../frontend/src/app/lib/task-drafts.ts#L1) |
| Team and dashboards | Team merge/filter, Admin calculations and concurrency, and Supervisor own-vs-manageable lane partitioning. [Directory](../frontend/tests/team-directory.test.mjs#L1), [Owner dashboard](../frontend/tests/dashboard-company-overview.test.mjs#L1), [Supervisor dashboard](../frontend/tests/dashboard-supervisor-overview.test.mjs#L1) |
| Task and Assistance | Task workflow capabilities, mocked browser forward/progress/history/permissions on desktop/mobile, and assistance description prefix cleanup. [Task gates](../frontend/tests/company-task-presentation.test.mjs#L1), [Task browser harness](../frontend/tests/task-forwarding.browser.mjs#L923), [Assistance description](../frontend/tests/assistance-task-description.test.mjs#L1) |
| Company, Team and reports browser fixture | Mocked company creation, organization/shop/department controls, Team/placement scope and client-side PDF. The harness needs a local frontend and browser and can write screenshots/downloads. [Browser scenarios](../frontend/tests/company-creation.browser.mjs#L346), [Test notes](../frontend/README.md#L30) |

This audit reviewed source and fixtures. It did not execute tests, open the browser, start a server, contact a provider or query a database. The delivered document is the only workspace change.

### Recommended acceptance checks when using this contract

1. Test each role's sidebar, direct-link permissions and action gates separately. Include revoked or stale sessions, cross-account/company switch, authorized Supervisor reads and unauthorized Employee management attempts.
2. Verify structured task and assignment state for the same task in all visible perspectives. Cover Owner → Supervisor, Owner → Employee, Supervisor → Employee, live forward and repeated forward, protected forwarded removal, ongoing progress, incomplete and completion evidence. Assert a request-key retry creates one effect.
3. Verify Assistance routes by actual assigning global user and limits each conversation to its participant rules. Test notification aggregation across companies, 204 read behavior, mobile focus and old reply conflicts.
4. Test stable company/shop/department identity and nullable fields with a no-shop company, same-name departments under distinct shops, central departments and multi-company team users. Confirm role switches and shared accounts preserve correct owner and local IDs.
5. Test current and historical report cutoffs in IST and from a non-IST browser, compare viewer/rollup counters, and verify read-only notification redaction. Preserve pagination and PDF output inputs.
6. Validate browser mobile/desktop, keyboard focus/dialog behavior and backend authorization with isolated fixtures after approving the later design. No evidence from this audit establishes that a future API version or a deployed environment passes those checks.

## Appendix A — Frontend source inventory

All 92 frontend application source files are listed below. “Client directive” means the file explicitly begins with `use client`; a shared helper can still run in the client graph without that directive. Dependency directories, generated Next output and private environment files were excluded.

### Shell and shared components

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/components/BrandedLoader.tsx`](../frontend/src/components/BrandedLoader.tsx) | 41 | React component |
| [`src/components/CompanyPicker.tsx`](../frontend/src/components/CompanyPicker.tsx) | 31 | React component, client directive |
| [`src/components/DashboardShell.tsx`](../frontend/src/components/DashboardShell.tsx) | 462 | React component, client directive |
| [`src/components/PaginationBar.tsx`](../frontend/src/components/PaginationBar.tsx) | 101 | React component, client directive |
| [`src/components/RouteLoadingOverlay.tsx`](../frontend/src/components/RouteLoadingOverlay.tsx) | 40 | React component, client directive |
| [`src/components/SessionBoundary.tsx`](../frontend/src/components/SessionBoundary.tsx) | 103 | React component, client directive |
| [`src/components/TeamHeader.tsx`](../frontend/src/components/TeamHeader.tsx) | 39 | React component |
| [`src/components/WorkspaceIcon.tsx`](../frontend/src/components/WorkspaceIcon.tsx) | 224 | React component |
| [`src/components/WorkspaceLoading.tsx`](../frontend/src/components/WorkspaceLoading.tsx) | 16 | React component |
| [`src/components/WorkspacePageHeader.tsx`](../frontend/src/components/WorkspacePageHeader.tsx) | 29 | React component |

### Root layout and shared styles

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/globals.css`](../frontend/src/app/globals.css) | 782 | Style |
| [`src/app/layout.tsx`](../frontend/src/app/layout.tsx) | 34 | Layout |
| [`src/app/loading.tsx`](../frontend/src/app/loading.tsx) | 5 | Loading boundary |
| [`src/app/page.tsx`](../frontend/src/app/page.tsx) | 5 | Page |

### Browser session, transport and utilities

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/lib/api-transport.ts`](../frontend/src/app/lib/api-transport.ts) | 119 | Logic or contract |
| [`src/app/lib/api.ts`](../frontend/src/app/lib/api.ts) | 66 | Logic or contract |
| [`src/app/lib/auth.ts`](../frontend/src/app/lib/auth.ts) | 30 | Logic or contract, client directive |
| [`src/app/lib/company-selection.ts`](../frontend/src/app/lib/company-selection.ts) | 15 | Logic or contract |
| [`src/app/lib/customToast.tsx`](../frontend/src/app/lib/customToast.tsx) | 116 | React component, client directive |
| [`src/app/lib/date.ts`](../frontend/src/app/lib/date.ts) | 112 | Logic or contract |
| [`src/app/lib/employee-departments.mjs`](../frontend/src/app/lib/employee-departments.mjs) | 7 | Logic or contract |
| [`src/app/lib/employee-detail-requests.ts`](../frontend/src/app/lib/employee-detail-requests.ts) | 18 | Logic or contract |
| [`src/app/lib/navigation-state.ts`](../frontend/src/app/lib/navigation-state.ts) | 68 | Logic or contract |
| [`src/app/lib/overview-requests.ts`](../frontend/src/app/lib/overview-requests.ts) | 26 | Logic or contract |
| [`src/app/lib/request-sequence.ts`](../frontend/src/app/lib/request-sequence.ts) | 21 | Logic or contract |
| [`src/app/lib/roles.mjs`](../frontend/src/app/lib/roles.mjs) | 37 | Logic or contract |
| [`src/app/lib/session-refresh.ts`](../frontend/src/app/lib/session-refresh.ts) | 33 | Logic or contract |
| [`src/app/lib/session-store.ts`](../frontend/src/app/lib/session-store.ts) | 144 | Logic or contract |
| [`src/app/lib/task-drafts.ts`](../frontend/src/app/lib/task-drafts.ts) | 30 | Logic or contract |
| [`src/app/lib/useLatestRequest.ts`](../frontend/src/app/lib/useLatestRequest.ts) | 19 | Logic or contract, client directive |
| [`src/app/lib/web-session.ts`](../frontend/src/app/lib/web-session.ts) | 37 | Logic or contract, client directive |
| [`src/app/lib/workspace.ts`](../frontend/src/app/lib/workspace.ts) | 75 | Logic or contract |

### Sign-in and account

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/auth/login/page.tsx`](../frontend/src/app/auth/login/page.tsx) | 259 | Page, client directive |
| [`src/app/my-account/ChangePassword.tsx`](../frontend/src/app/my-account/ChangePassword.tsx) | 128 | React component, client directive |
| [`src/app/my-account/page.tsx`](../frontend/src/app/my-account/page.tsx) | 119 | Page, client directive |

### Dashboard

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/dashboard/AdminDashboard.tsx`](../frontend/src/app/dashboard/AdminDashboard.tsx) | 275 | React component, client directive |
| [`src/app/dashboard/DashboardPagination.tsx`](../frontend/src/app/dashboard/DashboardPagination.tsx) | 52 | React component, client directive |
| [`src/app/dashboard/OrganizationOverview.tsx`](../frontend/src/app/dashboard/OrganizationOverview.tsx) | 119 | React component, client directive |
| [`src/app/dashboard/SupervisorDashboard.tsx`](../frontend/src/app/dashboard/SupervisorDashboard.tsx) | 229 | React component, client directive |
| [`src/app/dashboard/TaskStatusBar.tsx`](../frontend/src/app/dashboard/TaskStatusBar.tsx) | 14 | React component |
| [`src/app/dashboard/admin-dashboard.module.css`](../frontend/src/app/dashboard/admin-dashboard.module.css) | 708 | Style |
| [`src/app/dashboard/company-overview.ts`](../frontend/src/app/dashboard/company-overview.ts) | 81 | Logic or contract |
| [`src/app/dashboard/page.tsx`](../frontend/src/app/dashboard/page.tsx) | 45 | Page, client directive |
| [`src/app/dashboard/supervisor-overview.ts`](../frontend/src/app/dashboard/supervisor-overview.ts) | 17 | Logic or contract |
| [`src/app/dashboard/types.ts`](../frontend/src/app/dashboard/types.ts) | 90 | Logic or contract |

### Tasks

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/tasks/TaskConversation.tsx`](../frontend/src/app/tasks/TaskConversation.tsx) | 219 | React component, client directive |
| [`src/app/tasks/TaskDepartmentField.tsx`](../frontend/src/app/tasks/TaskDepartmentField.tsx) | 40 | React component |
| [`src/app/tasks/TaskEditor.tsx`](../frontend/src/app/tasks/TaskEditor.tsx) | 743 | React component, client directive |
| [`src/app/tasks/TaskForwardDialog.tsx`](../frontend/src/app/tasks/TaskForwardDialog.tsx) | 256 | React component |
| [`src/app/tasks/TaskForwardedBadge.tsx`](../frontend/src/app/tasks/TaskForwardedBadge.tsx) | 5 | React component |
| [`src/app/tasks/TaskUpdates.tsx`](../frontend/src/app/tasks/TaskUpdates.tsx) | 179 | React component, client directive |
| [`src/app/tasks/[id]/edit/page.tsx`](../frontend/src/app/tasks/%5Bid%5D/edit/page.tsx) | 12 | Page |
| [`src/app/tasks/completion-photo.ts`](../frontend/src/app/tasks/completion-photo.ts) | 25 | Logic or contract |
| [`src/app/tasks/new/page.tsx`](../frontend/src/app/tasks/new/page.tsx) | 5 | Page |
| [`src/app/tasks/page.tsx`](../frontend/src/app/tasks/page.tsx) | 496 | Page, client directive |
| [`src/app/tasks/task-presentation.ts`](../frontend/src/app/tasks/task-presentation.ts) | 27 | Logic or contract |
| [`src/app/tasks/tasks.module.css`](../frontend/src/app/tasks/tasks.module.css) | 738 | Style |

### Assistance

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/assistance/AssistanceMessageForm.tsx`](../frontend/src/app/assistance/AssistanceMessageForm.tsx) | 47 | React component, client directive |
| [`src/app/assistance/AssistanceThread.tsx`](../frontend/src/app/assistance/AssistanceThread.tsx) | 149 | React component, client directive |
| [`src/app/assistance/TaskAssistance.tsx`](../frontend/src/app/assistance/TaskAssistance.tsx) | 102 | React component, client directive |
| [`src/app/assistance/assistance-api.ts`](../frontend/src/app/assistance/assistance-api.ts) | 55 | Logic or contract |
| [`src/app/assistance/page.tsx`](../frontend/src/app/assistance/page.tsx) | 186 | Page, client directive |
| [`src/app/assistance/task-description.ts`](../frontend/src/app/assistance/task-description.ts) | 15 | Logic or contract |

### Companies and organization

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/companies/CompaniesWorkspace.tsx`](../frontend/src/app/companies/CompaniesWorkspace.tsx) | 69 | React component, client directive |
| [`src/app/companies/CompanyEditor.tsx`](../frontend/src/app/companies/CompanyEditor.tsx) | 396 | React component, client directive |
| [`src/app/companies/CopyDepartments.tsx`](../frontend/src/app/companies/CopyDepartments.tsx) | 247 | React component, client directive |
| [`src/app/companies/OrganizationEditor.tsx`](../frontend/src/app/companies/OrganizationEditor.tsx) | 793 | React component, client directive |
| [`src/app/companies/[companyId]/edit/page.tsx`](../frontend/src/app/companies/%5BcompanyId%5D/edit/page.tsx) | 9 | Page |
| [`src/app/companies/company-types.ts`](../frontend/src/app/companies/company-types.ts) | 39 | Logic or contract |
| [`src/app/companies/company-workspace.tsx`](../frontend/src/app/companies/company-workspace.tsx) | 184 | React component, client directive |
| [`src/app/companies/layout.tsx`](../frontend/src/app/companies/layout.tsx) | 9 | Layout |
| [`src/app/companies/new/page.tsx`](../frontend/src/app/companies/new/page.tsx) | 8 | Page |
| [`src/app/companies/organization-api.ts`](../frontend/src/app/companies/organization-api.ts) | 40 | Logic or contract, client directive |
| [`src/app/companies/page.tsx`](../frontend/src/app/companies/page.tsx) | 394 | Page, client directive |

### Team and Owner administration

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/employees/AdminForm.tsx`](../frontend/src/app/employees/AdminForm.tsx) | 233 | React component, client directive |
| [`src/app/employees/EmployeeEditor.tsx`](../frontend/src/app/employees/EmployeeEditor.tsx) | 790 | React component, client directive |
| [`src/app/employees/EmployeeOrganizationFields.tsx`](../frontend/src/app/employees/EmployeeOrganizationFields.tsx) | 226 | React component, client directive |
| [`src/app/employees/TeamBadges.tsx`](../frontend/src/app/employees/TeamBadges.tsx) | 44 | React component |
| [`src/app/employees/[id]/edit/page.tsx`](../frontend/src/app/employees/%5Bid%5D/edit/page.tsx) | 16 | Page |
| [`src/app/employees/[id]/page.tsx`](../frontend/src/app/employees/%5Bid%5D/page.tsx) | 340 | Page, client directive |
| [`src/app/employees/new/page.tsx`](../frontend/src/app/employees/new/page.tsx) | 32 | Page |
| [`src/app/employees/page.tsx`](../frontend/src/app/employees/page.tsx) | 530 | Page, client directive |
| [`src/app/employees/team-directory.module.css`](../frontend/src/app/employees/team-directory.module.css) | 263 | Style |
| [`src/app/employees/team-directory.ts`](../frontend/src/app/employees/team-directory.ts) | 126 | Logic or contract |
| [`src/app/owners/AdminDetails.tsx`](../frontend/src/app/owners/AdminDetails.tsx) | 302 | React component, client directive |
| [`src/app/owners/[id]/edit/page.tsx`](../frontend/src/app/owners/%5Bid%5D/edit/page.tsx) | 10 | Page |
| [`src/app/owners/[id]/page.tsx`](../frontend/src/app/owners/%5Bid%5D/page.tsx) | 10 | Page |
| [`src/app/owners/page.tsx`](../frontend/src/app/owners/page.tsx) | 5 | Page |

### Reports and WhatsApp Logs

| Frontend file | Source lines | Role in inventory |
|---|---:|---|
| [`src/app/activity/page.tsx`](../frontend/src/app/activity/page.tsx) | 261 | Page, client directive |
| [`src/app/daily-reports/layout.tsx`](../frontend/src/app/daily-reports/layout.tsx) | 10 | Layout |
| [`src/app/daily-reports/page.tsx`](../frontend/src/app/daily-reports/page.tsx) | 268 | Page, client directive |
| [`src/app/daily-reports/report-pdf.ts`](../frontend/src/app/daily-reports/report-pdf.ts) | 146 | Logic or contract |

### Build and local operation files

| Frontend file | Scope |
|---|---|
| [`package.json`](../frontend/package.json) | Framework, libraries and commands |
| [`next.config.ts`](../frontend/next.config.ts) | Next App Router configuration and API rewrite |
| [`api-upstream.ts`](../frontend/api-upstream.ts) | Server-side upstream selection and URL validation |
| [`isolation.config.ts`](../frontend/isolation.config.ts) | Restricted test routing |
| [`scripts/load-port.mjs`](../frontend/scripts/load-port.mjs) | Port setup for dev/start commands |
| [`scripts/read-env-port.cjs`](../frontend/scripts/read-env-port.cjs) | Narrow PORT configuration parser |
| [`tsconfig.json`](../frontend/tsconfig.json) | TypeScript and app alias configuration |
| [`eslint.config.mjs`](../frontend/eslint.config.mjs) | Source lint rules |
| [`postcss.config.mjs`](../frontend/postcss.config.mjs) | Tailwind PostCSS plugin |
| [`.env.example`](../frontend/.env.example) | Public frontend settings template |
| [`README.md`](../frontend/README.md) | Local startup and mocked browser harness notes |

## Appendix B — Declared response, form and row shapes

These source type declarations show optional fields and nullability as declared in the checkout. Some are frontend-only state or projections. Runtime validation is defined by the form, session parser and API, rather than the TypeScript type by itself. The request methods and actual submitted fields are in sections 4–10.

### [`src/app/lib/session-store.ts`](../frontend/src/app/lib/session-store.ts#L4)

```ts
export type SessionMembership = { companyId: string; companyName: string; employeeId: string };
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  roles: [Role];
  companyName?: string;
  companyId?: string;
  memberships?: SessionMembership[];
};
export type SessionSnapshot = { revision: string; token: string; user: SessionUser | null };
```

### [`src/app/dashboard/types.ts`](../frontend/src/app/dashboard/types.ts#L3)

```ts
export type Employee = {
  id: string;
  name: string;
  email: string;
  phone: string;
  whatsappVerified?: boolean | null;
  roles: string[];
  active: boolean;
  hasLoginAccess?: boolean;
  loginEmail?: string;
  companyId: string;
  companyName: string;
  department: string;
  supervisorDepartments?: string[];
  organizationAssignments?: Placement[];
  supervisedDepartmentIds?: string[];
  sharedAccount?: boolean;
};
export type TaskTypeLocal = 'SIMPLE';
export type ForwardedAssignment = { assignmentId: string; employeeId: string; name: string };
export type Task = {
  id: string;
  referenceId: string;
  title: string;
  description: string;
  type: TaskTypeLocal;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  companyId: string;
  companyName: string;
  assignedEmployeeIds: string[];


  departmentId?: string | null;
  departmentName?: string | null;
  assignedByName?: string | null;
  creatorName?: string | null;
  originalAssignerName?: string | null;
  currentAssignerName?: string | null;
  assignedEmployees: Pick<Employee, 'id' | 'name' | 'roles' | 'active'>[];
  createdAt?: string | null;
  dueDate: string | null;
  canManage?: boolean;
  canForward?: boolean;
  forwardedByMe?: boolean;
  forwardedAssignments?: ForwardedAssignment[];
};
export type NotificationLog = {
  id: string;
  category: string;
  message: string;
  status: 'SENT' | 'FAILED' | null;
  direction: 'INBOUND' | 'OUTBOUND';
  state: string;
  deliveryStatus: string | null;
  channel: 'WHATSAPP' | 'SYSTEM';
  recipientRoles: string[];
  createdAt: string;
};
export type PaginatedResponse<T> = { items: T[]; total: number; page: number; perPage: number };
export type DailyPendingSummary = {
  generatedAt: string;
  totalPendingTasks: number;
  companyId: string;
  companyName: string;
  departments: Array<{ id: string; name: string; subcategoryName: string | null }>;
  period: { startDate: string; endDate: string } | null;

  departmentName: string | null;
  employeeTaskBreakdown: Array<{
    employeeId: string;
    employeeName: string;
    pending: number;
    completed: number;
  }>;
};
export type Meta = { roles: string[]; taskTypes: TaskTypeLocal[] };
export type SectionKey =
  | 'overview'
  | 'tasks'
  | 'assistance'
  | 'companies'
  | 'daily-reports'
  | 'activity'
  | 'employees'
  | 'owners'
  | 'account';
export type NavItem = { key: SectionKey; label: string };
```

### [`src/app/companies/company-types.ts`](../frontend/src/app/companies/company-types.ts#L1)

```ts
export type CompanyStatus = 'active' | 'inactive';
export type CompanyDraft = {
  name: string;
  description: string;
  departments?: readonly string[];
  status: CompanyStatus;
};
export type Company = Readonly<CompanyDraft & { id: string; whatsappPrefix: string; departments: readonly string[] }>;
```

### [`src/app/companies/organization-api.ts`](../frontend/src/app/companies/organization-api.ts#L6)

```ts
export type OrganizationDepartment = { id: string; name: string; active: boolean; subcategoryId?: string | null };
export type OrganizationSubcategory = { id: string; name: string; code?: string | null; departments: OrganizationDepartment[] };
export type Organization = {
  allowsSubcategories?: boolean;
  subcategories?: OrganizationSubcategory[];
  uncategorizedDepartments?: OrganizationDepartment[];
};
export type Placement = { departmentId: string; subcategoryName?: string | null; departmentName: string; active: boolean };
```

### [`src/app/companies/OrganizationEditor.tsx`](../frontend/src/app/companies/OrganizationEditor.tsx#L55)

```ts
type SaveData = { name: string; active: boolean };
```

### [`src/app/dashboard/company-overview.ts`](../frontend/src/app/dashboard/company-overview.ts#L7)

```ts
export type Deadline = {
  id: string;
  title: string;
  company: Company;
  time: number;
  overdue: boolean;
};
export type WorkloadStats = {
  total: number;
  counts: Record<Task['status'], number>;
  overdue: number;
  dueToday: number;
};
export type CompanyOverview = WorkloadStats & {
  deadlines: Deadline[];
};
export type DepartmentWorkload = { id: string; name: string; stats: WorkloadStats };
export type WorkloadGroup = DepartmentWorkload & { departments: DepartmentWorkload[] };
export type CompanyWorkload = { companyId: string; stats: WorkloadStats; groups: WorkloadGroup[] };
```

### [`src/app/dashboard/OrganizationOverview.tsx`](../frontend/src/app/dashboard/OrganizationOverview.tsx#L9)

```ts
type Row = {
  id: string;
  name: string;
  subcategoryName?: string | null;
  pending: number;
  inProgress: number;
  completed: number;
};
type Overview = { companyId: string; departments: Row[]; employees?: Row[] };
```

### [`src/app/employees/EmployeeEditor.tsx`](../frontend/src/app/employees/EmployeeEditor.tsx#L42)

```ts
type EmployeeEditorRecord = Employee & {
  isActive?: boolean;
};
type EmployeeFormState = {
  name: string;
  email: string;
  phone: string;
  password: string;
  role: Role | '';
  isActive: boolean;
  loginEnabled: boolean;
  loginEmail: string;
  loginPassword: string;
};
```

### [`src/app/employees/team-directory.ts`](../frontend/src/app/employees/team-directory.ts#L39)

```ts
export type AdminAccount = {
  id: string;
  name: string;
  email: string;
  whatsappNumber: string | null;
  whatsappVerified?: boolean;
  role: 'ADMIN';
  active: boolean;
  companies: { id: string; name: string }[];
};
export type TeamMember = {
  id: string;
  companyId: string | null;
  name: string;
  email: string;
  phone: string;
  whatsappVerified?: boolean | null;
  companyNames: string[];
  departmentNames: string[];
  subcategoryNames: string[];
  role: Role;
  active: boolean;
};
```

### [`src/app/owners/AdminDetails.tsx`](../frontend/src/app/owners/AdminDetails.tsx#L16)

```ts
type Admin = AdminAccount & { canEdit: boolean; canChangeCompanies: boolean };
```

### [`src/app/tasks/TaskEditor.tsx`](../frontend/src/app/tasks/TaskEditor.tsx#L26)

```ts
type PriorityChoice = Task['priority'];
type Assignee = Pick<Employee, 'id' | 'name' | 'roles' | 'active' | 'department' | 'organizationAssignments'>;
```

### [`src/app/tasks/TaskForwardDialog.tsx`](../frontend/src/app/tasks/TaskForwardDialog.tsx#L6)

```ts
type Candidate = { employeeId: string; name: string };
type Candidates = { items: Candidate[]; hasMore: boolean };
```

### [`src/app/tasks/TaskUpdates.tsx`](../frontend/src/app/tasks/TaskUpdates.tsx#L12)

```ts
export type ProgressAction = 'STARTED' | 'PROGRESS' | 'COMPLETED' | 'INCOMPLETE';
type Update = {
  id: string;
  action: ProgressAction;
  note: string | null;
  incompleteReason?: string | null;
  recordedAt: string;
  employeeName: string;
  hasPhoto: boolean;
  departmentName: string | null;
};
type Assignment = {
  id: string;
  action: 'INITIAL' | 'CHANGED' | 'LEGACY_ADDED' | 'LEGACY_REMOVED';
  actorName: string | null;
  occurredAt: string;
  previousAssignees: { id: string; name: string }[];
  newAssignees: { id: string; name: string }[];
  departmentName: string | null;
};
```

### [`src/app/assistance/assistance-api.ts`](../frontend/src/app/assistance/assistance-api.ts#L4)

```ts
export type AssistancePagination = Omit<PaginatedResponse<never>, 'items'>;
export type Recipient = { id: string; name: string };
export type AssistanceConversation = {
  id: string;
  companyId: string;
  taskId: string;
  taskReferenceId: string;
  taskTitle: string;
  taskDescription: string;
  companyName: string;
  departmentName: string | null;
  subcategoryName: string | null;
  requesterName: string;
  recipientName: string;
  initialMessage: string;
  sent: boolean;
  replied: boolean;
  updatedAt: string;
};
export type AssistanceMessage = {
  id: string;
  sender: string;
  own: boolean;
  fromRequester: boolean;
  content: string;
  createdAt: string;
};
export type AssistanceNotifications = {
  unread: number;
  previews: {
    id: string;
    companyId: string;
    conversationId: string;
    sender: string;
    taskTitle: string;
    preview: string;
  }[];
};
export type ConversationLink = { id: string; companyId: string };
```

### [`src/app/assistance/TaskAssistance.tsx`](../frontend/src/app/assistance/TaskAssistance.tsx#L10)

```ts
type TaskOptions = AssistancePagination & { recipients: Recipient[]; conversations: AssistanceConversation[] };
```

### [`src/app/assistance/AssistanceThread.tsx`](../frontend/src/app/assistance/AssistanceThread.tsx#L11)

```ts
type Detail = AssistanceConversation & AssistancePagination & { messages: AssistanceMessage[] };
```

### [`src/app/activity/page.tsx`](../frontend/src/app/activity/page.tsx#L20)

```ts
type ActivityPageQuery = { page: number; perPage: number };
```

## Appendix C — Literal form and input source index

This is the static JSX inventory. Button-driven progress, forwarding, sharing, read receipts, and other non-form workflows remain part of the functional audit. Lines can represent conditional or repeated parts of a form.

| File | `<form>` lines | `<input>`, `<textarea>`, and `<select>` lines |
|---|---|---|
| [`src/app/assistance/AssistanceMessageForm.tsx`](../frontend/src/app/assistance/AssistanceMessageForm.tsx#L32) | 32 | `textarea` 36 |
| [`src/app/auth/login/page.tsx`](../frontend/src/app/auth/login/page.tsx#L134) | 134 | `input` 155, `input` 200 |
| [`src/app/companies/CompanyEditor.tsx`](../frontend/src/app/companies/CompanyEditor.tsx#L103) | 103 | `input` 146, `select` 170, `textarea` 198 |
| [`src/app/companies/CopyDepartments.tsx`](../frontend/src/app/companies/CopyDepartments.tsx#L125) | 125 | `select` 136, `input` 181 |
| [`src/app/companies/OrganizationEditor.tsx`](../frontend/src/app/companies/OrganizationEditor.tsx#L107) | 107, 207 | `input` 111, `input` 121, `select` 210, `select` 275 |
| [`src/app/companies/page.tsx`](../frontend/src/app/companies/page.tsx#L237) | — | `input` 237 |
| [`src/app/daily-reports/page.tsx`](../frontend/src/app/daily-reports/page.tsx#L132) | 132 | `input` 135, `input` 138, `select` 142 |
| [`src/app/dashboard/AdminDashboard.tsx`](../frontend/src/app/dashboard/AdminDashboard.tsx#L255) | — | `input` 255 |
| [`src/app/dashboard/DashboardPagination.tsx`](../frontend/src/app/dashboard/DashboardPagination.tsx#L41) | — | `select` 41 |
| [`src/app/employees/AdminForm.tsx`](../frontend/src/app/employees/AdminForm.tsx#L94) | 94 | `input` 103, `input` 127, `input` 150, `input` 165, `input` 187 |
| [`src/app/employees/EmployeeEditor.tsx`](../frontend/src/app/employees/EmployeeEditor.tsx#L421) | 421 | `input` 255, `select` 463, `select` 519, `input` 592, `input` 622, `input` 648, `input` 678, `input` 703 |
| [`src/app/employees/EmployeeOrganizationFields.tsx`](../frontend/src/app/employees/EmployeeOrganizationFields.tsx#L52) | — | `select` 52, `select` 60, `select` 138, `select` 144, `input` 159, `select` 205, `input` 216 |
| [`src/app/employees/page.tsx`](../frontend/src/app/employees/page.tsx#L382) | — | `input` 382, `select` 399 |
| [`src/app/my-account/ChangePassword.tsx`](../frontend/src/app/my-account/ChangePassword.tsx#L79) | 79 | `input` 94 |
| [`src/app/owners/AdminDetails.tsx`](../frontend/src/app/owners/AdminDetails.tsx#L66) | 66 | `input` 73, `input` 83, `input` 94, `input` 123 |
| [`src/app/tasks/TaskConversation.tsx`](../frontend/src/app/tasks/TaskConversation.tsx#L153) | — | `textarea` 153, `input` 162, `textarea` 186 |
| [`src/app/tasks/TaskDepartmentField.tsx`](../frontend/src/app/tasks/TaskDepartmentField.tsx#L31) | — | `select` 31 |
| [`src/app/tasks/TaskEditor.tsx`](../frontend/src/app/tasks/TaskEditor.tsx#L421) | 421 | `select` 46, `input` 438, `input` 449, `textarea` 477, `input` 498, `textarea` 516, `input` 599, `select` 613, `select` 631, `input` 658 |
| [`src/app/tasks/TaskForwardDialog.tsx`](../frontend/src/app/tasks/TaskForwardDialog.tsx#L188) | — | `input` 188 |
| [`src/app/tasks/page.tsx`](../frontend/src/app/tasks/page.tsx#L360) | — | `input` 360, `select` 363, `select` 393, `select` 398, `select` 404, `select` 424, `select` 430, `input` 435 |
| [`src/components/CompanyPicker.tsx`](../frontend/src/components/CompanyPicker.tsx#L15) | — | `select` 15 |
| [`src/components/PaginationBar.tsx`](../frontend/src/components/PaginationBar.tsx#L67) | — | `select` 67 |

Counts from the current source **12 literal forms** and **70 literal input/select/textarea controls**.
