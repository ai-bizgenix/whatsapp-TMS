import type { Metadata } from 'next';
import { CompanyEditor } from '../CompanyEditor';

export const metadata: Metadata = { title: 'Add Company' };

export default function AddCompanyPage() {
  return <CompanyEditor />;
}
