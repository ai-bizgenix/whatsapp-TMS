'use client';

import { ApiError, requestLogin, requestSession } from './api';
import { getSessionIdentity, getToken, getUser, saveAuth } from './auth';
import { createSessionRefresher } from './session-refresh';
import { parseSessionUser } from './session-store';

export const refreshSession = createSessionRefresher(getSessionIdentity, getToken, getUser, async () => {
  const companyId = getUser()?.companyId;
  let profile: unknown;
  try {
    profile = await requestSession(companyId);
  } catch (error) {
    if (!companyId || !(error instanceof ApiError) || error.status !== 403) throw error;
    profile = await requestSession();
  }
  const user = parseSessionUser(profile);
  if (!user) throw new Error('Invalid session response.');
  return user;
});

export async function signIn(credentials: { email: string; password: string }) {
  const response = await requestLogin(credentials);
  const data = response?.data;
  const user = parseSessionUser(data);
  if (
    !user ||
    !data ||
    typeof data !== 'object' ||
    !('access_token' in data) ||
    typeof data.access_token !== 'string'
  ) {
    throw new Error('Invalid login response.');
  }
  saveAuth(data.access_token, user);
  refreshSession.markVerified(getSessionIdentity());
}
