import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Daily Reports',
};

export default function DailyReportsLayout({ children }: { children: ReactNode }) {
  return children;
}
