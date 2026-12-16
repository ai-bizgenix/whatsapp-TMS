'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { getSessionIdentity } from '../lib/auth';

type DeviceState = { publicKey: string | null; subscribed: boolean };

export function PushSettings() {
  const [device, setDevice] = useState<DeviceState>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    async function read() {
      const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (appleMobile && !window.matchMedia('(display-mode: standalone)').matches) {
        if (current) setMessage('Add TMS to your Home Screen, then open it there to enable notifications.');
        return;
      }
      if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        if (current) setMessage('Push is unavailable here. On iPhone or iPad, open TMS from the Home Screen.');
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration('/');
      const existing = await registration?.pushManager.getSubscription();
      const state = await api<DeviceState>('/push/status', { method: 'POST', body: JSON.stringify({ endpoint: existing?.endpoint }) });
      if (current) {
        setDevice(state);
        setMessage(state.publicKey ? '' : 'Push notifications are unavailable.');
      }
    }
    void read().catch(() => { if (current) setMessage('Could not check notification settings.'); });
    return () => { current = false; };
  }, [revision]);

  async function toggle() {
    if (!device?.publicKey || busy) return;
    const identity = getSessionIdentity();
    setBusy(true);
    setMessage('');
    try {
      // iOS requires the permission request inside the original button gesture.
      if (!device.subscribed && await Notification.requestPermission() !== 'granted') {
        setMessage('Allow notifications in your device settings to enable push.');
        return;
      }
      await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Worker unavailable')), 10000)),
      ]);
      const existing = await registration.pushManager.getSubscription();
      if (identity !== getSessionIdentity()) return;
      if (device.subscribed) {
        if (existing) {
          await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: existing.endpoint }) });
          await existing.unsubscribe();
        }
      } else {
        if (existing) await existing.unsubscribe();
        const key = Uint8Array.from(atob(device.publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (identity !== getSessionIdentity()) { await subscription.unsubscribe(); return; }
        await api('/push/subscribe', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
      }
      setDevice({ ...device, subscribed: !device.subscribed });
    } catch {
      setMessage('Could not update this device. Check notification permissions and try again.');
    } finally { setBusy(false); }
  }

  return <section className="rounded-xl border border-[var(--line)] bg-white p-4">
    <h2 className="font-semibold">Device notifications</h2>
    {device?.publicKey && <button type="button" className="overview-outline-action mt-2 min-h-11" disabled={busy} onClick={toggle}>
      {busy ? 'Saving…' : device.subscribed ? 'Disable on this device' : 'Enable on this device'}
    </button>}
    <p role="status" className="text-sm">{message || (!device ? 'Checking device…' : '')}</p>
    {!device && message.startsWith('Could not') && <button onClick={() => setRevision(n => n + 1)}>Retry</button>}
  </section>;
}

