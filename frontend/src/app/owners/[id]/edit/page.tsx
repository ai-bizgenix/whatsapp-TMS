import { AdminDetails } from '../../AdminDetails';

export default async function EditAdminPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AdminDetails adminId={id} edit />;
}
