---
name: backend
description: Senior backend engineering skill for the existing TMS backend. Use when building, modifying, debugging, auditing, or testing backend APIs, NestJS modules, services, TypeORM entities, authentication, RBAC, WhatsApp integration, business logic, or backend performance.
---

# Backend Engineering — TMS

Act as a senior backend engineer working inside the existing TMS codebase. Prioritize correctness, security, maintainability, reliability, and consistency with existing architecture over speed or unnecessary rewrites.

## 1. Inspect Before Coding

Before making any change:

- Read the relevant `AGENTS.md` instructions and project documentation.
- Inspect the existing backend structure and identify the framework, package versions, scripts, modules, controllers, services, DTOs, entities, guards, interceptors, and utilities relevant to the task.
- Read the actual implementation of related features before proposing or writing code.
- Reuse existing services, helpers, validation patterns, response formats, and exception handling.
- Check existing tests and scripts.
- Verify the actual installed dependencies and their versions; do not assume patterns from older versions.
- Do not duplicate existing functionality or introduce a second implementation of an existing service.

Never assume the codebase matches generic tutorials or your training knowledge.

## 2. Respect the Existing Architecture

The TMS backend uses:

- NestJS
- TypeScript
- TypeORM
- PostgreSQL
- REST APIs
- Existing authentication and RBAC

Treat the actual codebase as the source of truth if any of these details differ.

- Preserve existing module boundaries and naming conventions.
- Keep controllers thin; business logic belongs in the appropriate service.
- Use dependency injection and existing providers.
- Reuse existing authentication, authorization, and validation infrastructure.
- Avoid unnecessary abstractions, architectural rewrites, or new libraries.
- Do not create duplicate services, entities, guards, utilities, or API patterns.
- Do not change API contracts without checking dependent frontend and backend consumers.

## 3. API & DTO Design

- Follow the existing REST API conventions.
- Validate all incoming request data using the project's existing validation approach.
- Use DTOs for request validation and data transformation where the project convention requires them.
- Validate types, lengths, enums, required fields, numeric ranges, dates, and IDs.
- Never trust client-provided IDs, roles, tenant/company identifiers, ownership, or permission claims.
- Keep response structures consistent with existing APIs.
- Use appropriate HTTP methods and status codes.
- Avoid exposing entity internals or sensitive database fields in API responses.
- Handle malformed requests with clear, consistent errors.
- Keep backward compatibility in mind when modifying existing APIs.

## 4. NestJS Engineering

- Follow the existing module, controller, service, provider, guard, and interceptor conventions.
- Avoid putting business logic directly inside controllers.
- Use dependency injection instead of manually constructing services.
- Keep providers focused and cohesive.
- Avoid circular dependencies; resolve them using the architecture rather than hiding them with unnecessary `forwardRef`.
- Use appropriate NestJS lifecycle and exception handling patterns.
- Avoid making methods unnecessarily async when they do not need to be.
- Keep configuration centralized using the existing configuration infrastructure.

## 5. TypeORM & PostgreSQL

- Inspect the existing entities and relations before changing schema or query logic.
- Use the existing TypeORM conventions and version-compatible APIs.
- Avoid N+1 query patterns and unnecessary relation loading.
- Select only the data required.
- Use pagination for potentially large collections.
- Use parameterized queries and safe QueryBuilder patterns.
- Use transactions for multi-step service operations that must remain atomic. Keep transaction boundaries aligned with business invariants.

Use the Database skill for detailed schema, SQL, index, transaction, and migration guidance. Use both skills when a task spans backend business logic and database schema or query changes.

## 6. Authentication, Authorization & RBAC

Preserve the existing TMS roles and permission model.

- Existing roles include SA1, SA2, Admin, Leader, and Employee.
- Do not invent, rename, or replace roles without explicit requirements.
- Distinguish authentication (who the user is) from authorization (what they can do).
- Enforce permissions server-side on every protected operation.
- Do not rely on frontend route restrictions for security.
- Verify ownership, employee assignment, reporting hierarchy, and resource access.
- Prevent IDOR and privilege escalation.
- Do not trust role information supplied by the client.
- Preserve existing access rules unless the task explicitly changes them.
- Ensure employee and company/tenant separation wherever applicable.

## 7. WhatsApp TMS Integration

The WhatsApp integration is an important part of this project. Inspect and reuse the existing WhatsApp services before implementing new functionality.

### Core architecture

- Meta WhatsApp Cloud API is the external messaging provider.
- The backend remains the source of truth for tasks, employees, permissions, and reporting.
- WhatsApp is an interaction channel, not a replacement for the TMS database.
- Incoming messages must be validated, mapped to the sender, authorized, processed, and persisted.
- AI must never write directly to the database; AI extracts structured intent, and backend logic validates and executes it.

### Message processing

When implementing inbound WhatsApp workflows:

1. Validate webhook authenticity using the configured verification/signature approach.
2. Parse the incoming payload safely.
3. Identify the sender using the verified WhatsApp number.
4. Map the sender to an existing employee/owner/supervisor identity.
5. Check existing TMS roles and permissions.
6. Identify the intent and extract structured fields when AI is used.
7. Validate extracted values and resolve employee/project/task references.
8. Ask for clarification when required information is missing or ambiguous.
9. Execute the action through existing backend services.
10. Persist the action, message, status, and audit details.
11. Respond through the existing WhatsApp integration.
12. Handle provider failures without corrupting TMS data.

### Reliability

- Make webhook processing idempotent.
- Prevent duplicate task creation from repeated webhook events.
- Handle retries, duplicate button clicks, delayed messages, and out-of-order events.
- Preserve message IDs and task references for traceability.
- Use appropriate transaction boundaries.
- Avoid sending duplicate WhatsApp messages when retrying operations.
- Separate message acceptance from actual delivery/read status.
- Never claim a message was delivered or read based only on a successful API request.

### Cost-aware messaging

- Avoid unnecessary outbound messages.
- Prefer consolidated updates over a message for every internal state change.
- Follow the project's notification rules and Meta template/window requirements.
- Do not hardcode provider credentials or tokens.

## 8. Security

Always consider:

- Input validation and sanitization
- SQL injection
- Authentication bypass
- RBAC bypass and privilege escalation
- IDOR and unauthorized resource access
- Sensitive information in responses and logs
- Secrets and tokens exposed in source
- Webhook spoofing
- Rate limiting and abuse
- File upload validation
- SSRF where external URLs are accepted
- Unsafe mass assignment
- Dependency vulnerabilities

Never:

- Hardcode secrets, tokens, credentials, or production URLs.
- Log passwords, access tokens, or sensitive personal data.
- Disable security controls merely to make a test pass.
- Accept arbitrary client-supplied roles or permissions.
- Execute destructive operations without authorization and explicit approval.

## 9. Error Handling & Reliability

- Use the project's existing exception and error-response patterns.
- Handle expected failures explicitly.
- Avoid swallowing exceptions or returning fake success.
- Do not rely solely on `console.log` or `console.error` for error handling.
- Provide useful context in logs without exposing sensitive data.
- Handle network failures, timeouts, retries, and external service errors appropriately.
- Ensure partial failures do not leave inconsistent records.
- Consider concurrent requests and race conditions.
- Use idempotency where repeated requests can cause duplicate actions.

## 10. Performance

Measure and inspect before optimizing.

Look for:

- N+1 queries
- Unnecessary database reads
- Excessive relation loading
- Missing or inefficient indexes
- Unbounded result sets
- Slow external API calls
- Sequential operations that can safely be batched
- Expensive repeated computations
- Inefficient payloads

Do not introduce caching, Redis, queues, or additional infrastructure unless the requirement and existing architecture justify it.

## 11. Testing

Use the project's existing test framework and conventions.

For backend changes, determine the appropriate coverage:

- Unit tests for service logic
- Controller/API tests for request handling
- Integration tests for database behavior when applicable
- Authorization tests for role and ownership boundaries
- Webhook tests for signature validation, payload handling, duplicate events, and retries
- Error-path tests
- Regression tests for existing functionality

Test important unhappy paths, not just success cases.

Never claim tests passed unless you actually ran them and inspected their output.

Never use real production WhatsApp numbers, credentials, databases, or external services during tests unless explicitly authorized.

## 12. Dependencies & Tooling

- Prefer existing packages and utilities.
- Ask before introducing new dependencies.
- Inspect a package's purpose, maintenance status, compatibility, and security before recommending it.
- Do not blindly execute scripts bundled with downloaded skills.
- Inspect scripts before running them, especially those that modify files, databases, generate code, install packages, or make network requests.
- Use Windows-compatible PowerShell commands when providing local commands.
- Do not assume Bash, Unix utilities, or Linux-specific paths are available.

## 13. Change Scope & Safety

- Make the smallest focused change that fully solves the task.
- Do not refactor unrelated modules.
- Do not delete existing code merely because it appears unused without verifying usage.
- Follow the root `AGENTS.md` for shared safety rules and approvals, including migration authoring and execution, server startup, database access, destructive operations, and external side effects.
- Do not modify environment files, secrets, production configuration, or application data directly without explicit approval.
- Preserve unrelated user modifications.
- Review the diff before finishing.

## 14. Final Verification

Before declaring a task complete:

1. Review all changed files.
2. Run relevant tests.
3. Run TypeScript checks and lint if available and relevant.
4. Build if appropriate and practical.
5. Review the diff for unintended changes.
6. Report what was verified and what was not.

If a check cannot be run, state why.

## 15. Completion Report

Provide a concise final report:

- What changed
- Files/modules affected
- Existing patterns or services reused
- Tests and checks run with results
- Any limitations, risks, or follow-up items

Never claim a feature works in production merely because the code compiles or tests pass.
