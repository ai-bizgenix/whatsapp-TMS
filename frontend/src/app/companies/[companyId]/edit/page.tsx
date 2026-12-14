import type { Metadata } from 'next';
import { CompanyEditor } from '../../CompanyEditor';

export const metadata: Metadata = { title: 'Edit Company' };

export default async function EditCompanyPage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  return <CompanyEditor companyId={companyId} />;
}
