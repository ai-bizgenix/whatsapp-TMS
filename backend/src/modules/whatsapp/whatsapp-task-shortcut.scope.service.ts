import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { WorkScope } from '../core/core.service';
import {
  shortcutPlacementKey,
  type ShortcutCode,
  type ShortcutPlacement,
  type ShortcutRecipientRole,
  type ShortcutRoster,
  type ShortcutRosterRow,
} from './whatsapp-task-shortcut.types';

type LocationRow = Pick<
  ShortcutPlacement,
  'companyId' | 'companyCode' | 'code' | 'shopId' | 'shopCode'
> & {
  departmentId: string | null;
  departmentName: string | null;
};

type RosterRow = ShortcutPlacement & {
  employeeId: string | null;
  employeeName: string | null;
  employeeRole: ShortcutRosterRow['employeeRole'] | null;
};

const locations = `locations AS (
  SELECT c.id AS company_id, c.whatsapp_prefix AS company_code,
    'AN'::text AS code, NULL::uuid AS shop_id, NULL::text AS shop_code
  FROM public.companies c
  WHERE c.id = $1 AND c.is_active AND c.whatsapp_prefix = 'AN'
    AND NOT c.allows_subcategories
  UNION ALL
  SELECT c.id, c.whatsapp_prefix, s.code, s.id, s.code
  FROM public.companies c
  JOIN public.subcategories s ON s.company_id = c.id AND s.code IN ('PSA', 'PDC')
  JOIN public.subcategories sibling ON sibling.company_id = c.id
    AND sibling.code IN ('PSA', 'PDC') AND sibling.code <> s.code
  WHERE c.id = $1 AND c.is_active AND c.allows_subcategories
    AND c.whatsapp_prefix <> 'AN'
)`;

@Injectable()
export class WhatsAppTaskShortcutScopeService {
  async placements(
    manager: Pick<EntityManager, 'query'>,
    scope: WorkScope,
    code: ShortcutCode | null,
  ): Promise<Pick<ShortcutRoster, 'available' | 'placements'>> {
    const managed = scope.supervisorDepartmentIds ?? null;
    const admin = scope.employeeId === null && managed === null;
    const supervisor = scope.employeeId !== null && managed !== null;
    if (code === null ? !supervisor : !admin)
      return { available: false, placements: [] };

    // The outer join retains a location with no eligible departments, so it
    // can be distinguished from a location outside the active company scope.
    const result: LocationRow[] = await manager.query(
      `WITH ${locations}
       SELECT l.company_id AS "companyId", l.company_code AS "companyCode", l.code,
         l.shop_id AS "shopId", l.shop_code AS "shopCode", d.id AS "departmentId",
         d.name AS "departmentName"
       FROM locations l
       LEFT JOIN public.departments d ON d.company_id = l.company_id AND d.is_active
         AND (d.subcategory_id IS NULL OR d.subcategory_id = l.shop_id)
         AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
       WHERE ($2::text IS NULL OR l.code = $2)
       ORDER BY l.code, lower(d.name), d.id`,
      [scope.companyId, code, managed],
    );
    return {
      available: result.length > 0,
      placements: result.filter(
        (row): row is ShortcutPlacement =>
          row.departmentId !== null && row.departmentName !== null,
      ),
    };
  }

  async roster(
    manager: Pick<EntityManager, 'query'>,
    scope: WorkScope,
    selected: readonly ShortcutPlacement[],
  ): Promise<Pick<ShortcutRoster, 'rows' | 'complete'>> {
    if (!selected.length) return { rows: [], complete: true };

    const managed = scope.supervisorDepartmentIds ?? null;
    if (
      (scope.employeeId === null) !== (managed === null) ||
      selected.some((placement) => placement.companyId !== scope.companyId)
    )
      return { rows: [], complete: false };

    // Read current placement and roster from one snapshot. A retained empty
    // placement lets the caller distinguish a complete scan from stale scope.
    const result: RosterRow[] = await manager.query(
      `WITH ${locations}, selected AS (
         SELECT DISTINCT *
         FROM unnest($3::text[], $4::uuid[], $5::uuid[]) AS s(code, department_id, shop_id)
       ), placements AS (
         SELECT l.*, d.id AS department_id, d.name AS department_name
         FROM locations l
         JOIN selected s ON s.code = l.code AND s.shop_id IS NOT DISTINCT FROM l.shop_id
         JOIN public.departments d ON d.company_id = l.company_id
           AND d.id = s.department_id AND d.is_active
           AND (d.subcategory_id IS NULL OR d.subcategory_id = l.shop_id)
           AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))
       ), department_ids AS (
         SELECT DISTINCT department_id FROM placements
       ), team AS (
         SELECT d.department_id, m.employee_id, m.user_id, m.role
         FROM department_ids d
         JOIN public.employee_departments p ON p.company_id = $1 AND p.department_id = d.department_id
         JOIN public.company_memberships m ON m.company_id = p.company_id AND m.employee_id = p.employee_id
           AND m.role = 'EMPLOYEE' AND m.is_active
         UNION ALL
         SELECT d.department_id, m.employee_id, m.user_id, m.role
         FROM department_ids d
         JOIN public.supervisor_departments p ON p.company_id = $1 AND p.department_id = d.department_id
         JOIN public.company_memberships m ON m.company_id = p.company_id AND m.user_id = p.supervisor_user_id
           AND m.role = p.role AND m.role = 'SUPERVISOR' AND m.is_active
         WHERE $2::uuid[] IS NULL
       ), roster AS (
         SELECT t.department_id, e.id AS employee_id, e.name AS employee_name, t.role AS employee_role
         FROM team t
         JOIN public.users u ON u.id = t.user_id AND u.role = t.role AND u.is_active
         JOIN public.employees e ON e.company_id = $1 AND e.id = t.employee_id AND e.is_active
       )
       SELECT p.company_id AS "companyId", p.company_code AS "companyCode", p.code,
         p.shop_id AS "shopId", p.shop_code AS "shopCode", p.department_id AS "departmentId",
         p.department_name AS "departmentName", r.employee_id AS "employeeId",
         r.employee_name AS "employeeName", r.employee_role AS "employeeRole"
       FROM placements p
       LEFT JOIN roster r ON r.department_id = p.department_id
       ORDER BY p.code, lower(p.department_name), p.department_id, lower(r.employee_name), r.employee_id`,
      [
        scope.companyId,
        managed,
        selected.map(({ code }) => code),
        selected.map(({ departmentId }) => departmentId),
        selected.map(({ shopId }) => shopId),
      ],
    );

    const found = new Set<string>();
    const rows: ShortcutRosterRow[] = [];
    for (const row of result) {
      const { employeeId, employeeName, employeeRole, ...placement } = row;
      found.add(shortcutPlacementKey(placement));
      if (employeeId && employeeName && employeeRole)
        rows.push({ employeeId, employeeName, employeeRole, placement });
    }
    return {
      rows,
      complete: selected.every((placement) =>
        found.has(shortcutPlacementKey(placement)),
      ),
    };
  }

  async lockedRecipient(
    manager: Pick<EntityManager, 'query'>,
    scope: WorkScope,
    actorId: string,
    placement: ShortcutPlacement,
    employeeId: string,
    role: ShortcutRecipientRole,
  ): Promise<{ name: string } | undefined> {
    if (placement.companyId !== scope.companyId) return;
    const supervisor = scope.employeeId !== null;
    if (
      supervisor &&
      (role !== 'EMPLOYEE' ||
        !scope.supervisorDepartmentIds?.includes(placement.departmentId))
    )
      return;
    const [recipient]: { name: string }[] = await manager.query(
      `WITH ${locations}
       SELECT e.name FROM locations l
       JOIN public.departments d ON d.company_id = l.company_id AND d.id = $4 AND d.is_active
         AND (d.subcategory_id IS NULL OR d.subcategory_id = l.shop_id)
       JOIN public.employees e ON e.company_id = l.company_id AND e.id = $5
         AND e.is_active AND e.whatsapp_number IS NOT NULL
       JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
         AND m.role = $6 AND m.is_active
       JOIN public.users u ON u.id = m.user_id AND u.role = m.role AND u.is_active
       WHERE l.code = $2 AND l.shop_id IS NOT DISTINCT FROM $3::uuid
         AND ($7::uuid IS NULL OR EXISTS (
           SELECT 1 FROM public.supervisor_departments s
           WHERE s.company_id = l.company_id AND s.department_id = d.id
             AND s.supervisor_user_id = $7 FOR SHARE OF s
         ))
         AND CASE WHEN m.role = 'SUPERVISOR' THEN EXISTS (
           SELECT 1 FROM public.supervisor_departments s
           WHERE s.company_id = l.company_id AND s.department_id = d.id
             AND s.supervisor_user_id = m.user_id FOR SHARE OF s
         ) ELSE EXISTS (
           SELECT 1 FROM public.employee_departments p
           WHERE p.company_id = l.company_id AND p.department_id = d.id
             AND p.employee_id = e.id FOR SHARE OF p
         ) END
       FOR SHARE OF d, e, m, u`,
      [
        scope.companyId,
        placement.code,
        placement.shopId,
        placement.departmentId,
        employeeId,
        role,
        supervisor ? actorId : null,
      ],
    );
    return recipient;
  }

  async maskedRecipientPhones(
    manager: Pick<EntityManager, 'query'>,
    companyId: string,
    employeeIds: readonly string[],
  ) {
    const rows: { id: string; masked: string }[] = await manager.query(
      `SELECT id, CASE WHEN whatsapp_number ~ '^[+]91[0-9]{10}$'
         THEN '+91 XXXXX ' || right(whatsapp_number, 5)
         ELSE 'XXXXX ' || right(whatsapp_number, 5) END AS masked
       FROM public.employees WHERE company_id = $1 AND id = ANY($2::uuid[])
         AND is_active AND length(whatsapp_number) >= 10`,
      [companyId, employeeIds],
    );
    return new Map(rows.map(({ id, masked }) => [id, masked]));
  }
}
