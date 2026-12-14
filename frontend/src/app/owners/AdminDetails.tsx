'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowLeftIcon, CheckIcon, PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useRouter } from 'next/navigation';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { WorkspacePageHeader } from '../../components/WorkspacePageHeader';
import { CompaniesWorkspace } from '../companies/CompaniesWorkspace';
import { useCompanies } from '../companies/company-workspace';
import type { AdminAccount } from '../employees/team-directory';
import { RoleBadge, WhatsAppVerificationBadge } from '../employees/TeamBadges';
import { api } from '../lib/api';
import { clearAuth } from '../lib/auth';

type Admin = AdminAccount & { canEdit: boolean; canChangeCompanies: boolean };
const directory = '/employees?role=admin';
const field =
  'workspace-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 py-2 text-sm';
const primary =
  'workspace-primary inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold disabled:opacity-60';

function AdminEditor({ admin, endpoint }: { admin: Admin; endpoint: string }) {
  const { companies } = useCompanies();
  const router = useRouter();
  const [companyIds, setCompanyIds] = useState(() =>
    admin.companies.map(({ id }) => id),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      const result = await api<{ reauthenticate: boolean }>(endpoint, {
        method: 'PATCH',
        body: JSON.stringify({
          name: data.get('name'),
          email: data.get('email'),
          whatsappNumber: data.get('whatsappNumber'),
          ...(admin.canChangeCompanies ? { companyIds } : {}),
        }),
      });
      if (result.reauthenticate) {
        clearAuth();
        router.replace('/auth/login');
      } else {
        router.replace(directory);
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Unable to update the Admin.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={save}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Full name
          <input
            name="name"
            defaultValue={admin.name}
            className={field}
            required
            maxLength={120}
          />
        </label>
        <label className="text-sm font-medium">
          Login email
          <input
            name="email"
            type="email"
            defaultValue={admin.email}
            className={field}
            required
            maxLength={254}
          />
        </label>
        <label className="text-sm font-medium">
          WhatsApp number
          <input
            name="whatsappNumber"
            type="tel"
            defaultValue={admin.whatsappNumber ?? ''}
            className={field}
            maxLength={32}
            placeholder="+91 98765 43210"
          />
          <span className="mt-1 block text-xs text-[var(--muted)]">
            Use the country code. Changing the number clears its verification
            status.
          </span>
        </label>
      </div>
      <fieldset className="space-y-1" disabled={saving}>
        <legend className="text-sm font-semibold">Company access</legend>
        {admin.canChangeCompanies ? (
          <div className="grid gap-x-4 sm:grid-cols-2">
            {companies
              .filter(
                ({ id, status }) =>
                  status === 'active' ||
                  admin.companies.some((company) => company.id === id),
              )
              .map(({ id, name, status }) => (
                <label
                  key={id}
                  className="flex min-h-11 items-center gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={companyIds.includes(id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setCompanyIds((current) =>
                        checked
                          ? [...current, id]
                          : current.filter((companyId) => companyId !== id),
                      );
                    }}
                  />
                  {name}
                  {status === 'inactive' ? ' (Inactive)' : ''}
                </label>
              ))}
          </div>
        ) : (
          <p className="mt-1 text-sm text-[var(--muted)]">
            {admin.companies.map(({ name }) => name).join(', ')}. Another Admin
            can change your company access.
          </p>
        )}
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary + ' workspace-compact-action'} disabled={saving} title="Save changes">
          <CheckIcon aria-hidden="true" className="size-4" />
          <span className="sr-only lg:not-sr-only">{saving ? 'Saving...' : 'Save changes'}</span>
        </button>
        <Link href={directory} className="overview-outline-action workspace-compact-action" title="Cancel">
          <XMarkIcon aria-hidden="true" className="size-4" />
          <span className="sr-only lg:not-sr-only">Cancel</span>
        </Link>
      </div>
    </form>
  );
}

function AdminProfile({ adminId, edit }: { adminId: string; edit: boolean }) {
  const [admin, setAdmin] = useState<Admin>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const endpoint = '/owners/' + encodeURIComponent(adminId);
  const editPath = '/owners/' + encodeURIComponent(adminId) + '/edit';

  useEffect(() => {
    const controller = new AbortController();
    void api<Admin>(endpoint, { signal: controller.signal }).then(
      (profile) => {
        if (!controller.signal.aborted) setAdmin(profile);
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : 'Unable to load the Admin.',
          );
      },
    );
    return () => controller.abort();
  }, [attempt, endpoint]);

  return (
    <section className="workspace-panel max-w-4xl space-y-4 p-4 sm:p-5" aria-label="Admin information">
      <WorkspacePageHeader
        heading={(
          <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-base font-semibold">
            <RoleBadge role="ADMIN" prominent />
            {admin?.name ? <span className="min-w-0">{admin.name}</span> : null}
          </h2>
        )}
        backLink={
          <Link href={directory} className="overview-text-action workspace-compact-action" title="Back to Team">
            <ArrowLeftIcon aria-hidden="true" className="size-4" />
            <span className="sr-only lg:not-sr-only">Back to Team</span>
          </Link>
        }
        actions={
          !edit && admin?.canEdit ? (
            <Link href={editPath} className={primary + ' workspace-compact-action'} title="Edit Admin">
              <PencilSquareIcon aria-hidden="true" className="size-4" />
              <span className="sr-only lg:not-sr-only">Edit Admin</span>
            </Link>
          ) : null
        }
      />
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="text-sm text-[var(--danger)]">
            {error}
          </p>
          <button
            type="button"
            className="overview-outline-action"
            onClick={() => {
              setError('');
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : !admin ? (
        <WorkspaceLoading message="Loading Admin..." />
      ) : edit && admin.canEdit ? (
        <AdminEditor admin={admin} endpoint={endpoint} />
      ) : (
        <div className="space-y-4">
          {!admin.canEdit ? (
            <p
              role={edit ? 'alert' : undefined}
              className="text-sm text-[var(--muted)]"
            >
              Editing this account requires access to every company assigned to
              this Admin.
            </p>
          ) : null}
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-[var(--muted)]">Full name</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">
                {admin.name}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted)]">Login email</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">
                {admin.email}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted)]">WhatsApp number</dt>
              <dd className="font-medium">
                {admin.whatsappNumber ?? 'Not added'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted)]">WhatsApp verification</dt>
              <dd className="mt-1">
                <WhatsAppVerificationBadge hasNumber={Boolean(admin.whatsappNumber)} verified={admin.whatsappVerified} />
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted)]">Status</dt>
              <dd className="font-medium">
                {admin.active ? 'Active' : 'Inactive'}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-[var(--muted)]">Company access</dt>
              <dd className="font-medium">
                {admin.companies.map(({ name }) => name).join(', ')}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}

export function AdminDetails({
  adminId,
  edit = false,
}: {
  adminId: string;
  edit?: boolean;
}) {
  return (
    <CompaniesWorkspace section="employees" pageTitle={edit ? 'Edit Admin' : 'Admin Details'}>
      <AdminProfile key={adminId} adminId={adminId} edit={edit} />
    </CompaniesWorkspace>
  );
}
