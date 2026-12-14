'use client';

import { useState, type FormEvent } from 'react';
import type { Recipient } from './assistance-api';

type Props = {
  recipient?: Recipient;
  onSubmit: (message: string) => Promise<void>;
};

export function AssistanceMessageForm({ recipient, onSubmit }: Props) {
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !message.trim()) return;
    setError('');
    setPending(true);
    try {
      await onSubmit(message.trim());
      setMessage('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send the assistance message.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--workspace-field-bg)] p-3 sm:p-4" onSubmit={send}>
      {recipient ? <p className="text-sm [overflow-wrap:anywhere]">To <strong>{recipient.name}</strong></p> : null}
      <label className="grid gap-1.5 font-semibold">
        {recipient ? 'What do you need help with?' : 'Write a reply'}
        <textarea required rows={3} maxLength={2000} disabled={pending} value={message} onChange={(event) => setMessage(event.target.value)}
          className="workspace-field min-h-11 w-full rounded-lg border bg-[var(--surface-strong)] px-3 py-2 text-base font-normal" />
      </label>
      <p className="text-sm text-[var(--muted)]">{recipient ? 'You can send one request for this task.' : 'You can send one reply to this request.'}</p>
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      <button type="submit" disabled={pending || !message.trim()}
        className="workspace-primary min-h-11 rounded-lg px-4 text-sm font-semibold disabled:opacity-60 sm:justify-self-end">
        {pending ? 'Sending…' : recipient ? 'Send request' : 'Send reply'}
      </button>
    </form>
  );
}
