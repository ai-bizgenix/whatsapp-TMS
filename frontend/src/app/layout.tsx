import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import { RouteLoadingOverlay } from '../components/RouteLoadingOverlay';
import { SessionBoundary } from '../components/SessionBoundary';
import { AppToaster } from './lib/customToast';
import './globals.css';

export const metadata: Metadata = {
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
        <AppToaster />
        <SessionBoundary>{children}</SessionBoundary>
        <Suspense fallback={null}><RouteLoadingOverlay /></Suspense>
      </body>
    </html>
  );
}
