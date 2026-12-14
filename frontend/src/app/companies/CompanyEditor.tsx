'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  CheckIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { showSuccessToast } from '../lib/customToast';
import {
  companyLimits,
  validateCompany,
  type CompanyDraft,
  type CompanyErrors,
} from './company-types';
import { useCompanies } from './company-workspace';
import { OrganizationEditor } from './OrganizationEditor';

const emptyDraft: CompanyDraft = {
  name: '',
  description: '',
  status: 'active',
};
const fieldClassName =
  'workspace-field min-h-11 w-full rounded-lg border px-3 py-2.5 text-base sm:text-sm';

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} role="alert" className="mt-1.5 text-sm text-[var(--danger)]">
      {message}
    </p>
  ) : null;
}

export function organizationEditorHref(companyId: string) {
  return '/companies/' + encodeURIComponent(companyId) + '/edit#organization';
}

function BackToCompanies() {
  return (
    <Link
      href="/companies"
      className="overview-text-action workspace-compact-action"
      title="Back to Companies"
    >
      <ArrowLeftIcon aria-hidden="true" className="size-4" />
      <span className="sr-only lg:not-sr-only">Back to Companies</span>
    </Link>
  );
}

export function CompanyForm({
  initial = emptyDraft,
  onSave,
  editing = false,
  onCancel,
}: {
  initial?: CompanyDraft;
  onSave: (draft: CompanyDraft) => Promise<void>;
  editing?: boolean;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [status, setStatus] = useState(initial.status);
  const [errors, setErrors] = useState<CompanyErrors>({});
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const draft = { name, description, status };
    const validation = validateCompany(draft);
    setErrors(validation);
    setSaveError('');
    if (validation.name || validation.description) {
      (validation.name ? nameRef : descriptionRef).current?.focus();
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : 'Unable to save the company. Try again.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className={
        onCancel
          ? undefined
          : `workspace-panel ${editing ? 'relative lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end' : 'max-w-3xl'}`
      }
      onSubmit={handleSubmit}
      noValidate
    >
      {editing && !onCancel ? (
        <Link
          href="/companies"
          className="workspace-icon-button absolute top-3 right-3 size-7 before:absolute before:-inset-2 before:content-[''] sm:right-4 [@media(max-height:30rem)]:top-2"
          aria-label="Back to Companies"
          title="Back to Companies"
        >
          <XMarkIcon aria-hidden="true" className="size-5" />
        </Link>
      ) : null}
      <div
        className={
          editing
            ? 'space-y-3 p-3 sm:px-4 sm:py-3 [@media(max-height:30rem)]:py-2'
            : 'space-y-4 p-4 sm:p-6'
        }
      >
        {!onCancel && !editing ? <BackToCompanies /> : null}
        <fieldset
          disabled={saving}
          className={`grid min-w-0 ${editing ? 'grid-cols-[minmax(0,1fr)_6rem] gap-2.5 sm:gap-3 md:items-start md:grid-cols-[minmax(0,1fr)_7rem_minmax(0,1.4fr)] [@media(max-height:30rem)]:gap-1.5' : 'gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]'}`}
        >
          <legend
            className={`mb-3 text-lg font-semibold tracking-tight ${editing ? '[@media(max-height:30rem)]:mb-1.5' : ''}`}
          >
            Company details
          </legend>
          <div>
            <label
              className="mb-1.5 block text-sm font-semibold"
              htmlFor="company-name"
            >
              Company name
            </label>
            <input
              ref={nameRef}
              id="company-name"
              className={fieldClassName}
              autoComplete="organization"
              maxLength={companyLimits.name}
              required
              value={name}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'company-name-error' : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setErrors((current) => ({ ...current, name: undefined }));
              }}
            />
            <FieldError id="company-name-error" message={errors.name} />
          </div>
          <div>
            <label
              className="mb-1.5 block text-sm font-semibold"
              htmlFor="company-status"
            >
              Status
            </label>
            <select
              id="company-status"
              className={fieldClassName}
              value={status}
              onChange={(event) =>
                setStatus(
                  event.target.value === 'inactive' ? 'inactive' : 'active',
                )
              }
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div
            className={
              editing ? 'col-span-2 min-w-0 md:col-span-1' : 'sm:col-span-2'
            }
          >
            <label
              className="mb-1.5 block text-sm font-semibold"
              htmlFor="company-description"
            >
              Description{' '}
              <span className="ml-1 font-normal text-[var(--muted)]">
                Optional
              </span>
            </label>
            <textarea
              ref={descriptionRef}
              id="company-description"
              className={
                fieldClassName +
                (editing
                  ? ' block h-20 resize-none md:h-11 [@media(max-height:30rem)]:h-11'
                  : ' min-h-20 resize-y')
              }
              maxLength={companyLimits.description}
              value={description}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={
                errors.description ? 'company-description-error' : undefined
              }
              onChange={(event) => {
                setDescription(event.target.value);
                setErrors((current) => ({
                  ...current,
                  description: undefined,
                }));
              }}
            />
            <FieldError
              id="company-description-error"
              message={errors.description}
            />
          </div>
        </fieldset>

        {!editing ? (
          <div className="flex items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--workspace-field-bg)] p-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]">
              <WorkspaceIcon name="building-2" className="size-5" />
            </span>
            <div>
              <p className="text-sm font-semibold">
                Set up your organization after saving
              </p>
              <p className="mt-0.5 text-sm text-[var(--muted)]">
                Add shops, sites and their departments after you create the
                company.
              </p>
            </div>
          </div>
        ) : null}
        {saveError ? (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {saveError}
          </p>
        ) : null}
      </div>
      <div
        className={`grid grid-cols-2 gap-2 rounded-b-2xl border-t border-[var(--line)] bg-[var(--surface-strong)] sm:flex sm:justify-end ${editing ? 'p-2.5 sm:px-4 lg:border-t-0 lg:bg-transparent lg:py-3 lg:pl-0 [@media(max-height:30rem)]:py-1.5' : 'p-4 sm:px-6'}`}
      >
        {onCancel ? (
          <button
            type="button"
            className="overview-outline-action justify-center"
            onClick={onCancel}
            disabled={saving}
          >
            Cancel
          </button>
        ) : (
          <Link
            href="/companies"
            className="overview-outline-action justify-center"
          >
            Cancel
          </Link>
        )}
        <button
          type="submit"
          disabled={saving}
          className="workspace-primary workspace-compact-action"
        >
          <CheckIcon aria-hidden="true" className="size-4" />
          {saving ? 'Saving…' : editing ? 'Save changes' : 'Create company'}
        </button>
      </div>
    </form>
  );
}

export function CompanyEditor({ companyId }: { companyId?: string }) {
  const router = useRouter();
  const { companies, saveCompany, loading, error, retry } = useCompanies();
  const company = companies.find((record) => record.id === companyId);
  const [mobilePanel, setMobilePanel] = useState<'details' | 'organization'>(
    'organization',
  );
  const active = company?.status === 'active';

  return (
    <>
      {companyId && loading ? (
        <div className="workspace-panel p-4">
          <BackToCompanies />
          <WorkspaceLoading message="Loading company…" />
        </div>
      ) : companyId && error ? (
        <div className="workspace-panel p-5">
          <BackToCompanies />
          <p role="alert">{error}</p>
          <button
            type="button"
            className="overview-outline-action workspace-compact-action"
            onClick={retry}
            title="Try again"
          >
            <ArrowPathIcon aria-hidden="true" className="size-4" />
            <span className="sr-only lg:not-sr-only">Try again</span>
          </button>
        </div>
      ) : companyId && !company ? (
        <section className="workspace-panel max-w-3xl p-5">
          <BackToCompanies />
          <h2 className="text-lg font-semibold">Company unavailable</h2>
          <p className="mt-2 text-[var(--muted)]">
            This company isn’t available to your account.
          </p>
        </section>
      ) : (
        <div
          className={
            active
              ? 'grid items-start gap-2.5 sm:max-md:landscape:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-4'
              : company
                ? 'max-w-3xl'
                : undefined
          }
        >
          {active ? (
            <div
              role="group"
              aria-label="Edit Company sections"
              className="workspace-panel grid grid-cols-2 gap-1 p-1 sm:landscape:hidden md:hidden"
            >
              {(
                [
                  ['details', 'Company details'],
                  ['organization', 'Structure'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mobilePanel === value}
                  className="min-h-11 rounded-lg px-1 text-sm font-semibold text-[var(--muted)] hover:bg-[var(--workspace-hover)] aria-pressed:bg-[var(--workspace-accent-soft)] aria-pressed:text-[var(--workspace-primary)]"
                  onClick={() => setMobilePanel(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <div
            className={
              active && mobilePanel !== 'details'
                ? 'hidden min-w-0 sm:landscape:block md:block'
                : 'min-w-0'
            }
          >
            <CompanyForm
              key={companyId ?? 'new'}
              initial={company ?? emptyDraft}
              editing={Boolean(companyId)}
              onSave={async (draft) => {
                const saved = await saveCompany(draft, companyId);
                showSuccessToast(
                  'Success',
                  companyId ? 'Company updated.' : 'Company added.',
                );
                if (!companyId)
                  router.push(
                    saved.status === 'active'
                      ? organizationEditorHref(saved.id)
                      : '/companies',
                  );
              }}
            />
          </div>
          {active ? (
            <div
              className={
                mobilePanel !== 'organization'
                  ? 'hidden min-w-0 sm:landscape:block md:block'
                  : 'min-w-0'
              }
            >
              <OrganizationEditor key={company.id} companyId={company.id} />
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
