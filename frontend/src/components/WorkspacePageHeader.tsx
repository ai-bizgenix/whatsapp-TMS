import type { ReactNode } from 'react';

type WorkspacePageHeaderProps = {
  heading?: ReactNode;
  actions?: ReactNode;
  backLink?: ReactNode;
};

export function WorkspacePageHeader({
  heading,
  actions,
  backLink,
}: WorkspacePageHeaderProps) {
  if (!backLink && !heading && !actions) return null;

  return (
    <header className="flex items-start gap-2 sm:items-center">
      {heading ? (
        <div className="min-w-0 self-center [overflow-wrap:anywhere]">
          {heading}
        </div>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
        {actions}
        {backLink}
      </div>
    </header>
  );
}
