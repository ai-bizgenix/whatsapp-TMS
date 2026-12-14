'use client';

import { LockClosedIcon } from '@heroicons/react/24/outline';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { clearAuth } from '../lib/auth';
import { showSuccessToast } from '../lib/customToast';
import { useLatestRequest } from '../lib/useLatestRequest';

const fields = [
  { name: 'currentPassword', label: 'Current password', autoComplete: 'current-password' },
  { name: 'newPassword', label: 'New password', autoComplete: 'new-password' },
  { name: 'confirmPassword', label: 'Confirm new password', autoComplete: 'new-password' },
] as const;

export function ChangePassword() {
  const requests = useLatestRequest();
  const [pending, setPending] = useState(false);
  const [confirmationError, setConfirmationError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const form = event.currentTarget;
    const values = new FormData(form);
    const currentPassword = values.get('currentPassword');
    const newPassword = values.get('newPassword');
    setErrorMessage('');
    if (newPassword !== values.get('confirmPassword')) {
      setConfirmationError(true);
      form.querySelector<HTMLInputElement>('#account-confirmPassword')?.focus();
      return;
    }

    const request = requests.begin();
    setPending(true);
    try {
      const result = await api<{ success?: boolean } | null>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!request.isCurrent()) return;
      if (result?.success !== true) {
        setErrorMessage('The password change could not be confirmed.');
        return;
      }
      showSuccessToast('Password changed', 'Sign in again with your new password.');
      clearAuth();
    } catch (error) {
      if (!request.isCurrent()) return;
      let message = 'Unable to change your password. Try again.';
      if (error instanceof ApiError) {
        if ([404, 405, 501].includes(error.status)) {
          message = 'Password changes are currently unavailable.';
        } else if ([400, 422].includes(error.status)) {
          message = 'Check your current password and the requirements for your new password.';
        } else if (error.status === 429) {
          message = 'Too many attempts. Wait a moment before trying again.';
        }
      }
      setErrorMessage(message);
    } finally {
      if (request.isCurrent()) setPending(false);
    }
  }

  return (
    <section className="workspace-panel max-w-3xl" aria-labelledby="account-password-title">
      <div className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-4 sm:px-6">
        <span className="overview-metric-icon" data-emphasized="true">
          <LockClosedIcon aria-hidden="true" className="size-[18px]" />
        </span>
        <h2 id="account-password-title" className="text-base font-semibold">Change password</h2>
      </div>

      <form
        method="post"
        className="space-y-4 px-4 py-4 sm:px-6 sm:py-5"
        aria-labelledby="account-password-title"
        onSubmit={handleSubmit}
        onChange={() => { setConfirmationError(false); setErrorMessage(''); }}
      >
        <fieldset disabled={pending} className="max-w-md space-y-4">
          {fields.map(({ name, label, autoComplete }) => {
            const id = `account-${name}`;
            const invalid = name === 'confirmPassword' && confirmationError;
            const hint = name === 'newPassword' ? 'account-password-hint' : undefined;
            return (
              <div key={name}>
                <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{label}</label>
                <input
                  id={id}
                  name={name}
                  type="password"
                  autoComplete={autoComplete}
                  required
                  minLength={hint ? 8 : undefined}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? 'account-password-confirmation-error' : hint}
                  className="workspace-field min-h-11 w-full rounded-xl border border-[var(--line)] px-3"
                />
                {hint && <p id={hint} className="mt-1.5 text-sm text-[var(--muted)]">Use at least 8 characters.</p>}
                {invalid && (
                  <p id="account-password-confirmation-error" role="alert" className="mt-1.5 text-sm text-[var(--danger)]">
                    The new passwords must match.
                  </p>
                )}
              </div>
            );
          })}
        </fieldset>

        {errorMessage && (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {errorMessage}
          </p>
        )}
        <button type="submit" disabled={pending} className="workspace-primary workspace-compact-action" title="Change password">
          <LockClosedIcon aria-hidden="true" className="size-4" />
          <span className="sr-only lg:not-sr-only">{pending ? 'Changing password…' : 'Change password'}</span>
        </button>
      </form>
    </section>
  );
}
