import { TaskEditor } from '../../TaskEditor';

type EditTaskPageProps = {
  params: Promise<{
    id: string;
  }>;
  searchParams: Promise<{ company?: string | string[]; list?: string | string[] }>;
};

export default async function EditTaskPage({ params, searchParams }: EditTaskPageProps) {
  const [{ id }, { company, list }] = await Promise.all([params, searchParams]);
  const companyId = typeof company === 'string' ? company : undefined;
  return <TaskEditor mode="edit" taskId={id} initialCompanyId={companyId}
    returnCompanyId={list === 'company' ? companyId : undefined} />;
}
