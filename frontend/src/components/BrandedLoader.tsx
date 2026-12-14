import { Squares2X2Icon } from '@heroicons/react/24/outline';

type BrandedLoaderProps = {
  message?: string;
  fullScreen?: boolean;
  overlay?: boolean;
};

export function BrandedLoader({
  message = 'Loading workspace...',
  fullScreen = true,
  overlay = false,
}: BrandedLoaderProps) {
  if (overlay) {
    return (
      <div className="branded-loader-overlay" aria-live="polite" role="status">
        <div className="branded-loader-backdrop" />
        <div className="branded-loader-card">
          <div className="branded-loader-orbit">
            <div className="branded-loader-ring" />
            <Squares2X2Icon aria-hidden="true" className="size-12 text-emerald-700" />
          </div>
          <p className="branded-loader-message">{message}</p>
        </div>
      </div>
    );
  }

  return (
    <main className={fullScreen ? 'branded-loader-page' : 'branded-loader-inline'}>
      <div className="branded-loader-backdrop" />
      <div className="branded-loader-card" role="status" aria-live="polite">
        <div className="branded-loader-orbit">
          <div className="branded-loader-ring" />
          <Squares2X2Icon aria-hidden="true" className="size-12 text-emerald-700" />
        </div>
        <p className="branded-loader-message">{message}</p>
      </div>
    </main>
  );
}
