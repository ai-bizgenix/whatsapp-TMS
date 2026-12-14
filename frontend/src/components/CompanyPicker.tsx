'use client';

import { useCompanies } from '../app/companies/company-workspace';
import { WorkspaceIcon } from './WorkspaceIcon';

export function CompanyPicker({ compact = false, disabled = false }: { compact?: boolean; disabled?: boolean }) {
  const { companies, selectedCompany, selectCompany } = useCompanies();
  const active = companies.filter(({ status }) => status === 'active');
  if (!selectedCompany) return null;

  return (
    <div className={`relative min-w-0 ${compact ? 'w-60 max-w-[calc(100vw-2rem)]' : ''}`}>
      <WorkspaceIcon name="building-2" className="pointer-events-none absolute top-3.5 left-3 size-4 text-[var(--workspace-primary)]" />
      {active.length > 1 ? (
        <select
          aria-label="Company"
          disabled={disabled}
          className="workspace-field min-h-11 w-full min-w-0 rounded-lg border pr-2 pl-9 text-base sm:text-sm"
          value={selectedCompany.id}
          onChange={(event) => selectCompany(event.target.value)}
        >
          {active.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      ) : (
        <p className="workspace-field min-h-11 rounded-lg border py-2.5 pr-3 pl-9 text-sm font-medium [overflow-wrap:anywhere]">
          {selectedCompany.name}
        </p>
      )}
    </div>
  );
}
