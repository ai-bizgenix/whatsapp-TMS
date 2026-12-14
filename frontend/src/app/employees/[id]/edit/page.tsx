import { EmployeeEditor } from '../../EmployeeEditor';

type EditEmployeePageProps = {
  params: Promise<{
    id: string;
  }>;
  searchParams: Promise<{ company?: string | string[]; team?: string | string[] }>;
};

export default async function EditEmployeePage({ params, searchParams }: EditEmployeePageProps) {
  const { id } = await params;
  const { company, team } = await searchParams;
  const companyId = typeof company === 'string' ? company : undefined;
  return <EmployeeEditor key={id + ':' + (companyId ?? '')} employeeId={id} mode="edit"
    initialCompanyId={companyId} teamCompany={team === 'all' ? 'all' : companyId} />;
}
