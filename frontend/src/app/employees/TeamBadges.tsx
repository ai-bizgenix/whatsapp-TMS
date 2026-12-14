import type { Role } from '../lib/roles.mjs';
import { teamRoles } from './team-directory';

export function RoleBadge({
  role,
  prominent = false,
}: {
  role: Role;
  prominent?: boolean;
}) {
  const style = teamRoles.find(({ value }) => value === role);
  if (!style) return null;

  return (
    <span
      className={`inline-flex rounded-full border px-2.5 font-semibold ${prominent ? 'py-1 text-sm' : 'py-0.5 text-xs'} ${style.badge}`}
    >
      {style.label}
    </span>
  );
}

export function WhatsAppVerificationBadge({
  hasNumber,
  verified,
}: {
  hasNumber: boolean;
  verified?: boolean | null;
}) {
  const label = !hasNumber
    ? 'No number'
    : verified == null
      ? 'Unavailable'
      : verified
        ? 'Verified'
        : 'Unverified';
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${hasNumber && verified ? 'bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]' : 'bg-[var(--workspace-field-bg)] text-[var(--muted)]'}`}
    >
      {label}
    </span>
  );
}
