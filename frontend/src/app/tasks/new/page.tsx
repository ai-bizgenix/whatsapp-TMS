import { TaskEditor } from '../TaskEditor';

export default async function NewTaskPage({ searchParams }: {
  searchParams: Promise<{ company?: string | string[]; list?: string | string[]; repeat?: string; back?: string }>;
}) {
  const { company, list, repeat, back } = await searchParams;
  const companyId = typeof company === 'string' ? company : undefined;
  const returnCompanyId = list === 'company' ? companyId : typeof list === 'string' ? list : undefined;
  return <TaskEditor mode="create" initialCompanyId={companyId} returnCompanyId={returnCompanyId}
    initialRepeat={repeat === '1'} returnToRepeatTasks={back === 'repeat'} />;
}
