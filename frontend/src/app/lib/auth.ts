'use client';

import { createSessionStore, EMPTY_SESSION, SESSION_KEY, type SessionUser } from './session-store';
export type AuthUser = SessionUser;
const listeners = new Set<() => void>();
function notify() { for (const listener of listeners) listener(); }
const storage = {
  getItem(key: string) { try { return typeof window === 'undefined' ? null : window.localStorage.getItem(key); } catch { return null; } },
  setItem(key: string, value: string) { window.localStorage.setItem(key, value); },
  removeItem(key: string) { window.localStorage.removeItem(key); },
};
export const sessionStore = createSessionStore(storage, notify, () => crypto.randomUUID());
export const getSessionSnapshot = () => typeof window === 'undefined' ? EMPTY_SESSION : sessionStore.read();
export const getSessionIdentity = () => typeof window === 'undefined' ? '' : sessionStore.identity();
export const getServerSessionSnapshot = () => EMPTY_SESSION;
export function subscribeSession(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function synchronizeSession(event: StorageEvent) {
  if (event.storageArea !== window.localStorage) return;
  if (event.key === SESSION_KEY || event.key === null) notify();
}
export function saveAuth(token: string, user: AuthUser) {
  sessionStore.save(token, user);
  document.cookie = 'crm_token=; path=/; max-age=0; samesite=lax';
}
export function clearAuth() {
  sessionStore.clear();
  if (typeof document !== 'undefined') document.cookie = 'crm_token=; path=/; max-age=0; samesite=lax';
}
export const getToken = () => getSessionSnapshot().token;
export const getUser = () => getSessionSnapshot().user;
