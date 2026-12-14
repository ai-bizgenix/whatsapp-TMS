'use client';

import type { ReactNode } from 'react';

type PaginationBarProps = {
  itemLabel: string;
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
  busy?: boolean;
  pageSizeOptions?: number[];
  onPageChange: (page: number) => void;
  onPerPageChange?: (perPage: number) => void;
};

function PaginationButton({
  children,
  disabled,
  label,
  onClick,
}: {
  children: ReactNode;
  disabled: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      className="flex size-11 shrink-0 items-center justify-center rounded-lg text-base font-semibold leading-none text-slate-700 transition-colors hover:bg-emerald-50 hover:text-emerald-800 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent motion-reduce:transition-none sm:text-xl"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

export function PaginationBar({
  itemLabel,
  page,
  perPage,
  total,
  totalPages,
  busy = false,
  pageSizeOptions = [10, 25, 50, 100],
  onPageChange,
  onPerPageChange,
}: PaginationBarProps) {
  const startIndex = total ? (page - 1) * perPage + 1 : 0;
  const endIndex = Math.min(page * perPage, total);
  const disablePrevious = busy || page <= 1;
  const disableNext = busy || page >= totalPages;

  return (
    <nav
      aria-label={`${itemLabel} pagination`}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-xs font-medium text-[var(--muted)] sm:flex sm:flex-wrap sm:gap-3 sm:text-sm"
    >
      <span aria-live="polite" className="min-w-0 [overflow-wrap:anywhere]">
        {itemLabel} {startIndex}-{endIndex} of {total}
      </span>
      {onPerPageChange ? <label className="flex items-center gap-1.5 whitespace-nowrap sm:gap-2">
        <span>Per page</span>
        <select
          aria-label={`${itemLabel} per page`}
          className="workspace-field h-11 rounded-xl border px-2 text-sm font-medium text-[var(--text)] sm:px-3"
          onChange={(event) => onPerPageChange(Number(event.target.value))}
          value={perPage}
        >
          {pageSizeOptions.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label> : null}

      <div className={`col-span-full items-center justify-center border-t border-[var(--line)] pt-1 sm:ml-auto sm:w-fit sm:gap-0.5 sm:rounded-xl sm:border sm:bg-[var(--surface-strong)] sm:p-0.5 ${totalPages > 1 ? 'flex' : 'hidden sm:flex'}`}>
        <PaginationButton disabled={disablePrevious} label="First page" onClick={() => onPageChange(1)}>
          &laquo;
        </PaginationButton>
        <PaginationButton disabled={disablePrevious} label="Previous page" onClick={() => onPageChange(Math.max(1, page - 1))}>
          &lsaquo;
        </PaginationButton>
        <span className="min-w-0 px-2 text-center tabular-nums sm:hidden">
          <span className="sr-only">Page {page} of {totalPages}</span>
          <span aria-hidden="true">{page} / {totalPages}</span>
        </span>
        <PaginationButton disabled={disableNext} label="Next page" onClick={() => onPageChange(Math.min(totalPages, page + 1))}>
          &rsaquo;
        </PaginationButton>
        <PaginationButton disabled={disableNext} label="Last page" onClick={() => onPageChange(totalPages)}>
          &raquo;
        </PaginationButton>
      </div>
    </nav>
  );
}
