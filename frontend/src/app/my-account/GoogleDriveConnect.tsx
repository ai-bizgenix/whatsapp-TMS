'use client';

import { useState } from 'react';
import { useCurrentUser } from '../../components/SessionBoundary';
import { useCompanies } from '../companies/company-workspace';
import { api } from '../lib/api';
import { getSessionIdentity } from '../lib/auth';
import { getCompanyRevision } from '../lib/company-selection';
import { isAdminRole } from '../lib/roles.mjs';
import { useLatestRequest } from '../lib/useLatestRequest';

const setupUserId = process.env.NEXT_PUBLIC_GOOGLE_DRIVE_SETUP_USER_ID?.trim().toLowerCase();
const setupOriginMessage = 'Open TMS on the same HTTPS address as the Google Drive callback, then try again.';
const invalidUrlMessage = 'Google Drive did not return a valid authorization URL.';

function authorizationUrl(value: unknown, origin: string) {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new Error(invalidUrlMessage);
  }
  const url = new URL(value);
  if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password) {
    throw new Error(invalidUrlMessage);
  }
  const redirect = url.searchParams.get('redirect_uri');
  if (redirect !== `${origin}/api/google-drive/callback`) {
    throw new Error(setupOriginMessage);
  }
  return url.href;
}

export function GoogleDriveConnect() {
  const user = useCurrentUser();
  const { selectedCompany, loading, error: companyError } = useCompanies();
  const requests = useLatestRequest();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const companyId = selectedCompany?.id;

  if (!setupUserId || !user || !isAdminRole(user.roles) || user.id.toLowerCase() !== setupUserId) return null;

  async function connect() {
    if (pending || loading || !companyId) return;
    const { origin, protocol } = window.location;
    if (protocol !== 'https:') {
      setError(setupOriginMessage);
      return;
    }

    const session = getSessionIdentity();
    const companyRevision = getCompanyRevision(session);
    const request = requests.begin();
    setPending(true);
    setError('');
    try {
      const result = await api<{ authorizationUrl?: unknown } | null>('/google-drive/connect', {
        method: 'POST',
        headers: { 'x-company-id': companyId },
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!request.isCurrent()) return;
      if (getCompanyRevision(session) !== companyRevision) {
        throw new Error('The active company changed. Try connecting again.');
      }
      window.location.assign(authorizationUrl(result?.authorizationUrl, origin));
    } catch (failure) {
      if (!request.isCurrent()) return;
      let message = 'Unable to start Google Drive setup.';
      if (failure instanceof DOMException && failure.name === 'TimeoutError') {
        message = 'Google Drive setup timed out. Try again.';
      } else if (failure instanceof TypeError) {
        message = 'Unable to reach the Google Drive setup endpoint. Check that TMS is using its same-origin API.';
      } else if (failure instanceof Error) {
        message = failure.message;
      }
      setError(message);
      setPending(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-[var(--line)] px-4 py-4 sm:px-6">
      <button
        type="button"
        className="overview-outline-action disabled:cursor-not-allowed disabled:opacity-60"
        disabled={pending || loading || !companyId}
        onClick={connect}
      >
        {pending ? 'Connecting…' : 'Connect Google Drive'}
      </button>
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      {!companyId && !error ? (
        <p role={companyError ? 'alert' : 'status'} className="text-sm text-[var(--muted)]">
          {loading ? 'Loading active company…' : companyError || 'An active company is required to connect Google Drive.'}
        </p>
      ) : null}
    </div>
  );
}
