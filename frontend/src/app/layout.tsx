import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import { RouteLoadingOverlay } from '../components/RouteLoadingOverlay';
import { SessionBoundary } from '../components/SessionBoundary';
import { AppToaster } from './lib/customToast';
import './globals.css';
import { PwaRegistration } from '../components/PwaRegistration';

export const metadata: Metadata = {
  icons: { apple: '/tms-180.png' },
  title: 'WhatsApp-Powered Task Management System',
  description: 'Manage Tasks, Track Progress & Stay Connected — All Through WhatsApp.Simplify task assignments, monitor employee progress, and receive automated daily updates.',
};

// Without this, mobile browsers use a desktop-width layout viewport and the
// responsive Tailwind breakpoints never apply at their intended phone sizes.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <PwaRegistration />
        <AppToaster />
        <SessionBoundary>{children}</SessionBoundary>
        <Suspense fallback={null}><RouteLoadingOverlay /></Suspense>
      </body>
    </html>
  );
}
