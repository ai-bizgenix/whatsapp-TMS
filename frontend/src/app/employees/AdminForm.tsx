'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useCompanies } from '../companies/company-workspace';
import { api } from '../lib/api';
import { showSuccessToast } from '../lib/customToast';
import { teamDirectoryHref } from './team-directory';

const fieldClassName =
  'workspace-field mt-1 w-full rounded-lg border px-3 py-2.5 text-base sm:text-sm';
const indiaCountryCode = '+91';
const ownerFields = [
  {
    key: 'name',
    label: 'Full name',
    type: 'text',
    autoComplete: 'off',
    maxLength: 120,
  },
  {
    key: 'email',
    label: 'Email',
    type: 'email',
    autoComplete: 'off',
    maxLength: 254,
  },
] as const;

export function AdminForm({ initialCompanyId, teamCompany }: { initialCompanyId?: string; teamCompany?: string }) {
  const router = useRouter();
  const { companies, selectedCompany, selectCompany } = useCompanies();
  const activeCompanies = companies.filter(
    (company) => company.status === 'active',
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [companyIds, setCompanyIds] = useState<string[]>(() => {
    const initial = activeCompanies.find(({ id }) => id === initialCompanyId) ?? selectedCompany;
    return initial ? [initial.id] : [];
  });
  const selectedCompanies = activeCompanies.filter((company) =>
    companyIds.includes(company.id),
  );
  const allCompaniesSelected =
    selectedCompanies.length === activeCompanies.length;

  async function addAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const fields = new FormData(event.currentTarget);
    const nationalNumber = String(fields.get('whatsappNumber') ?? '')
      .replace(/[\s()-]/g, '')
      .replace(/^\+91/, '');
    if (!/^\d{10}$/.test(nationalNumber)) {
      setSaveError(
        `Enter a 10-digit WhatsApp number. The country code is ${indiaCountryCode}.`,
      );
      return;
    }
    if (!selectedCompanies.length) {
      setSaveError('Choose at least one company.');
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await api('/owners', {
        method: 'POST',
        body: JSON.stringify({
          name: fields.get('name'),
          email: fields.get('email'),
          whatsappNumber: `${indiaCountryCode}${nationalNumber}`,
          password: fields.get('password'),
          companyIds: selectedCompanies.map((company) => company.id),
        }),
      });
      if (!selectedCompanies.some(({ id }) => id === selectedCompany?.id))
        selectCompany(selectedCompanies[0].id);
      showSuccessToast('Success', 'Admin added.');
      router.push(teamDirectoryHref(teamCompany, 'ADMIN'));
    } catch (failure) {
      setSaveError(
        failure instanceof Error ? failure.message : 'Unable to add the Admin.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <form
        onSubmit={addAdmin}
        className="workspace-panel space-y-4 p-5"
        aria-label="Create Admin"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {ownerFields.map(({ key, label, type, autoComplete, maxLength }) => (
            <label key={key} className="text-sm font-medium">
              {label}
              <input
                className={fieldClassName}
                name={key}
                type={type}
                required
                autoComplete={autoComplete}
                maxLength={maxLength}
              />
            </label>
          ))}
          <div>
            <label
              htmlFor="owner-whatsapp-number"
              className="text-sm font-medium"
            >
              WhatsApp number
            </label>
            <div className="relative mt-1">
              <span
                id="owner-whatsapp-country-code"
                className="pointer-events-none absolute inset-y-0 left-0 flex items-center border-r border-[var(--line)] px-3 text-sm text-[var(--muted)]"
              >
                {indiaCountryCode}
              </span>
              <input
                id="owner-whatsapp-number"
                aria-describedby="owner-whatsapp-country-code"
                className="workspace-field w-full rounded-lg border py-2.5 pr-3 pl-16 text-base sm:text-sm"
                name="whatsappNumber"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="10-digit number"
                maxLength={32}
                onChange={(event) => {
                  const input = event.currentTarget;
                  input.value = input.value
                    .replace(/^\s*\+91/, '')
                    .replace(/\D/g, '')
                    .slice(0, 10);
                }}
                required
              />
            </div>
          </div>
          <label className="text-sm font-medium">
            Password
            <input
              className={fieldClassName}
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
            />
          </label>
        </div>
        <fieldset className="space-y-1" disabled={saving}>
          <legend className="text-sm font-semibold">Company access</legend>
          {activeCompanies.length > 1 ? (
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={allCompaniesSelected}
                onChange={(event) => {
                  setCompanyIds(
                    event.target.checked
                      ? activeCompanies.map(({ id }) => id)
                      : [],
                  );
                  setSaveError('');
                }}
              />
              {activeCompanies.length === 2
                ? 'Select both companies'
                : 'Select all companies'}
            </label>
          ) : null}
          {activeCompanies.map(({ id, name }) => (
            <label
              key={id}
              className="flex min-h-11 items-center gap-2 text-sm"
            >
              <input
                type="checkbox"
                checked={companyIds.includes(id)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setCompanyIds((current) =>
                    checked
                      ? [...current, id]
                      : current.filter((companyId) => companyId !== id),
                  );
                  setSaveError('');
                }}
              />
              {name}
            </label>
          ))}
        </fieldset>
        {saveError ? (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {saveError}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={saving || !activeCompanies.length}
            className="workspace-primary workspace-compact-action"
            title="Create Admin"
          >
            <CheckIcon aria-hidden="true" className="size-4" />
            <span className="sr-only lg:not-sr-only">{saving ? 'Saving...' : 'Create Admin'}</span>
          </button>
          <button
            type="button"
            disabled={saving}
            className="overview-outline-action workspace-compact-action"
            title="Cancel"
            onClick={() => router.push(teamDirectoryHref(teamCompany))}
          >
            <XMarkIcon aria-hidden="true" className="size-4" />
            <span className="sr-only lg:not-sr-only">Cancel</span>
          </button>
        </div>
      </form>
    </>
  );
}
