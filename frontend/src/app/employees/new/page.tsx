import type { Viewport } from 'next';
import { CompaniesWorkspace } from '../../companies/CompaniesWorkspace';
import { AdminForm } from '../AdminForm';
import { EmployeeEditor } from '../EmployeeEditor';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
};

export default async function NewEmployeePage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string | string[]; company?: string | string[]; team?: string | string[] }>;
}) {
  const { role, company, team } = await searchParams;
  const companyId = typeof company === 'string' ? company : undefined;
  const teamCompany = team === 'all' ? 'all' : companyId;
  if (role === 'admin') {
    return (
      <CompaniesWorkspace section="employees" pageTitle="Create Admin">
        <AdminForm initialCompanyId={companyId} teamCompany={teamCompany} />
      </CompaniesWorkspace>
    );
  }
  const initialRole = role === 'supervisor' ? 'SUPERVISOR' : 'EMPLOYEE';
  return (
    <EmployeeEditor key={initialRole + ':' + (companyId ?? '')} mode="create" initialRole={initialRole}
      initialCompanyId={companyId} teamCompany={teamCompany} />
  );
}
