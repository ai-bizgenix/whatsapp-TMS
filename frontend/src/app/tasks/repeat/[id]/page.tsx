import { RepeatTasksWorkspace } from '../RepeatTasksWorkspace';

export default async function EditRepeatTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RepeatTasksWorkspace scheduleId={id} />;
}
