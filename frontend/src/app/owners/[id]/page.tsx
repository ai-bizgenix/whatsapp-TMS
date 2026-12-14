import { AdminDetails } from '../AdminDetails';

export default async function ViewAdminPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AdminDetails adminId={id} />;
}
