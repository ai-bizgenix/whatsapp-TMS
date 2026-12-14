import Link from 'next/link';
import { PlusIcon } from '@heroicons/react/24/outline';
import { teamRoles } from '../app/employees/team-directory';

export function TeamHeader({ canAdd, companyId, allCompanies }: { canAdd: boolean; companyId?: string; allCompanies?: boolean }) {
  if (!canAdd) return null;
  const scope = allCompanies ? '&team=all' : companyId ? '&company=' + encodeURIComponent(companyId) : '';
  return (
    <details
      className="relative"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}
    >
      <summary className="workspace-primary workspace-compact-action cursor-pointer list-none [&::-webkit-details-marker]:hidden" title="Add team member">
        <PlusIcon aria-hidden="true" className="size-4" />
        <span className="sr-only lg:not-sr-only">Add</span>
      </summary>
      <ul
        aria-label="Choose a role to add"
        className="workspace-popover absolute right-0 z-10 mt-2 w-40 p-1.5"
      >
        {teamRoles.map(({ value, label, href }) => (
          <li key={value}>
            <Link
              href={href + scope}
              className="flex min-h-11 items-center rounded-lg px-3 text-sm font-medium hover:bg-[var(--workspace-hover)]"
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
