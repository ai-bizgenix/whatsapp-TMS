import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { CompaniesWorkspace } from './CompaniesWorkspace';

export const metadata: Metadata = { title: 'Companies' };

export default function CompaniesLayout({ children }: { children: ReactNode }) {
  return <CompaniesWorkspace>{children}</CompaniesWorkspace>;
}
