import { WorkspaceIcon } from './WorkspaceIcon';

export function WorkspaceLoading({ message }: { message: string }) {
  return (
    <p
      role="status"
      className="flex min-h-28 items-center gap-3 px-4 py-5 text-sm text-[var(--muted)] sm:px-5"
    >
      <WorkspaceIcon
        name="loader-circle"
        className="size-5 shrink-0 text-[var(--workspace-primary)] motion-safe:animate-spin"
      />
      {message}
    </p>
  );
}
