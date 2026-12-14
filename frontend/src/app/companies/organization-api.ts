'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';

export type OrganizationDepartment = { id: string; name: string; active: boolean };
export type OrganizationSubcategory = { id: string; name: string; code: string | null; departments: OrganizationDepartment[] };
export type Organization = {
  allowsSubcategories: boolean;
  subcategories: OrganizationSubcategory[];
  uncategorizedDepartments: OrganizationDepartment[];
};
export type Placement = { departmentId: string; subcategoryName: string | null; departmentName: string; active: boolean };

export function subcategoryLabel({ name, code }: { name: string; code?: string | null }) {
  return code && code !== name ? `${name} (${code})` : name;
}

export function shopLabel({ name, code }: Pick<OrganizationSubcategory, 'name' | 'code'>) {
  return code && code !== name ? `${code} — ${name}` : name;
}

export function organizationDepartments(organization?: Organization) {
  const shops = organization?.allowsSubcategories ? organization.subcategories : [];
  return [
    ...shops.flatMap((shop) => shop.departments.map((department) => ({
      ...department, shopId: shop.id, shopName: shopLabel(shop),
    }))),
    ...(organization?.uncategorizedDepartments ?? []).map((department) => ({
      ...department, shopId: null, shopName: null,
    })),
  ];
}

export function taskShopLabel(organization: Organization | undefined, shopId: string | null) {
  if (shopId === null) return organization?.allowsSubcategories ? 'No shop' : undefined;
  if (!shopId) return undefined;
  const shop = organization?.subcategories.find(({ id }) => id === shopId);
  return shop ? shopLabel(shop) : 'Shop details unavailable';
}

export function organizationPath(companyId: string) {
  return '/companies/' + encodeURIComponent(companyId) + '/organization';
}

export function useOrganization(companyId?: string, forTasks = false) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ companyId: string; forTasks: boolean; value?: Organization; error?: string }>();

  useEffect(() => {
    if (!companyId) return;
    const request = new AbortController();
    void api<Organization>(organizationPath(companyId) + (forTasks ? '?scope=tasks' : ''), { signal: request.signal }).then((value) => {
      if (!request.signal.aborted) setResult({ companyId, forTasks, value });
    }, (error) => {
      if (!request.signal.aborted) setResult({ companyId, forTasks, error: error instanceof Error ? error.message : 'Unable to load the organization.' });
    });
    return () => request.abort();
  }, [attempt, companyId, forTasks]);

  return { result: result?.companyId === companyId && result?.forTasks === forTasks ? result : undefined,
    refresh: () => setAttempt((value) => value + 1) };
}
