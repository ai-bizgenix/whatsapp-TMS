# TMS — Project Instructions

## 1. Project Overview
This repository contains the TMS (Task Management System).
Understand the existing project architecture before making changes.
Do not assume the project is greenfield.

## 2. Tech Stack
- Frontend: Next.js, React, TypeScript, Tailwind CSS
- Backend: NestJS, TypeScript
- ORM: TypeORM
- Database: PostgreSQL
- Planned/selected database hosting: Neon
- Integrations: WhatsApp

Verify actual versions and existing implementations
before using version-specific APIs.

## 3. Mandatory Workflow
For every task:
1. Understand the request and scope.
2. Inspect relevant files and existing implementation.
3. Read applicable instructions and skills.
4. Plan before making complex changes.
5. Implement the smallest appropriate change only when the user requests or authorizes implementation.
6. Verify results within the authorized scope.
7. Report results honestly.

Keep read-only tasks read-only. Inspection, auditing, planning, and recommendations do not authorize implementation.

Do not perform unrelated refactoring.

## 4. Skills
Use the relevant skill when the task requires specialist guidance.

- Frontend tasks: use the frontend skill.
- Backend/API tasks: use the backend skill.
- Database/schema/query tasks: use the database skill.
- Tasks spanning backend business logic and database schema or query changes: use both skills.
- Full-stack tasks: use all applicable skills.

Read the full SKILL.md and follow its instructions.
Do not assume a skill has been applied without reading it.

## 5. Architecture
- Follow existing project architecture and conventions.
- Reuse existing components, services, utilities and patterns.
- Avoid duplicate implementations.
- Do not introduce unnecessary abstractions.
- Keep frontend, backend and database responsibilities separated.
- Do not change API contracts without checking their consumers.

## 6. Code Quality
- TypeScript strictness should be respected.
- Avoid `any` unless justified.
- Handle loading, empty, error and success states.
- Validate user input.
- Handle failures properly.
- Write maintainable and readable code.
- Avoid hardcoded secrets and sensitive information.

## 7. Dependencies
- Do not add, remove or upgrade dependencies without approval.
- Prefer existing installed packages and utilities.

## 8. Database Safety
- Inspect the existing database schema and migration history first.
- Never perform destructive database operations without explicit approval.
- Creating or editing a migration file is a code change and requires authorization to implement that change.
- Executing a migration against any database requires separate explicit authorization for the target database. Production migrations always require explicit approval.
- Never reset, truncate, or delete database data without approval.
- Do not enable production schema synchronization.

## 9. External Integrations
- Never send real WhatsApp messages or trigger external side effects
  unless explicitly authorized.
- Use mocks or isolated tests when appropriate.
- Do not expose API keys, tokens, or secrets.

## 10. Verification
Before running a verification command, inspect it and any scripts it invokes for file writes, including autofixes, generated output, and caches. Prefer non-mutating checks where possible. For read-only tasks, use only checks that leave files unchanged and respect the rest of the task scope.

Run the relevant checks for the changed area:
- Type checking
- Linting
- Relevant tests
- Build, when appropriate

Do not claim checks passed if they were not run.
Do not start servers, connect to real databases,
or perform live operations unless necessary and authorized.

## 11. Change Safety
- Preserve existing user modifications.
- Review the diff before finishing.
- Do not delete files without verifying their purpose.
- Do not perform git reset, force operations, or destructive cleanup.

## 12. Final Report
Summarize:
- What changed
- Files affected
- Tests/checks performed
- Results
- Remaining issues or unverified items
