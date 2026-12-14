// Prepared pure unit tests; do not execute until the separately pending test gate is approved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequestSequence } from '../src/app/lib/request-sequence.ts';
import { loadOverviewRequests } from '../src/app/lib/overview-requests.ts';
import { clearSubmittedTaskDrafts, mergeTaskDrafts } from '../src/app/lib/task-drafts.ts';

test('a replaced or cancelled request cannot publish an older response', async () => {
  const sequence = createRequestSequence(() => 'synthetic-account');
  const old = sequence.begin();
  let completeOld;
  let displayed;
  const oldResponse = new Promise((resolve) => {
    completeOld = resolve;
  }).then((value) => {
    if (old.isCurrent()) displayed = value;
  });
  const latest = sequence.begin();
  assert.equal(old.signal.aborted, true);
  if (latest.isCurrent()) displayed = 'latest';
  completeOld('older');
  await oldResponse;
  assert.equal(displayed, 'latest');
  sequence.cancel();
  assert.equal(latest.signal.aborted, true);
  assert.equal(latest.isCurrent(), false);
});

test('logout/account changes invalidate outstanding results without sharing an identity cache', () => {
  let identity = 'synthetic-A';
  const sequence = createRequestSequence(() => identity);
  const a = sequence.begin();
  identity = '';
  assert.equal(a.isCurrent(), false);
  identity = 'synthetic-B';
  const b = sequence.begin();
  assert.equal(a.isCurrent(), false);
  assert.equal(b.isCurrent(), true);
});

test('a captured cleanup cannot cancel a newer request', () => {
  const sequence = createRequestSequence(() => 'synthetic');
  const first = sequence.begin();
  const second = sequence.begin();
  first.cancel();
  assert.equal(second.isCurrent(), true);
});

test('overview has one initial log request and retains the 100-row period-count population', async () => {
  const paths = [];
  const signal = new AbortController().signal;
  const logs = {
    items: Array.from({ length: 100 }, (_, id) => ({ id })),
    total: 123,
    page: 1,
    perPage: 100,
  };
  const result = await loadOverviewRequests(async (path, init) => {
    paths.push(path);
    assert.equal(init.signal, signal);
    return path.startsWith('/reports/') ? logs : [];
  }, signal);
  assert.equal(paths.length, 2);
  assert.equal(paths[0], '/tasks');
  assert.deepEqual(
    paths.filter((path) => path.startsWith('/reports/')),
    ['/reports/notification-logs?page=1&perPage=100'],
  );
  assert.equal(result[1], logs);
  assert.equal(result[1].items.length, 100);
  assert.equal(result[1].total, 123);
});

test('clean drafts refresh while dirty and off-page drafts survive new responses', () => {
  const old = { title: 'old', description: '', completed: false };
  const dirty = { ...old, title: 'unsaved' };
  const fresh = { ...old, title: 'server', completed: true };
  const next = mergeTaskDrafts(
    { clean: old, dirty, offPage: dirty },
    { clean: old, dirty: old },
    { clean: fresh, dirty: fresh },
  );
  assert.deepEqual(next.clean, fresh);
  assert.deepEqual(next.dirty, dirty);
  assert.deepEqual(next.offPage, dirty);
});

test('extended overview log failure retains recent20 recovery without silently failing the whole page', async () => {
  const paths = [];
  const recent = { items: [{ id: 'recent' }], total: 123, page: 1, perPage: 20 };
  const result = await loadOverviewRequests(async (path) => {
    paths.push(path);
    if (path.includes('perPage=100')) throw new Error('Synthetic extended-history failure');
    return path.includes('perPage=20') ? recent : [];
  }, new AbortController().signal);
  assert.equal(paths.length, 3);
  assert.equal(paths.filter((path) => path.includes('perPage=20')).length, 1);
  assert.equal(result[1], recent);
});

test('an aborted or no-longer-owned overview does not start a fallback log request', async () => {
  const controller = new AbortController();
  const paths = [];
  await assert.rejects(
    loadOverviewRequests(async (path) => {
      paths.push(path);
      if (path.includes('perPage=100')) {
        controller.abort();
        throw new Error('Synthetic cancellation');
      }
      return [];
    }, controller.signal),
    /cancellation/,
  );
  assert.equal(
    paths.some((path) => path.includes('perPage=20')),
    false,
  );
  const changedAccountPaths = [];
  await assert.rejects(
    loadOverviewRequests(
      async (path) => {
        changedAccountPaths.push(path);
        if (path.includes('perPage=100')) throw new Error('Synthetic superseded account');
        return [];
      },
      new AbortController().signal,
      () => false,
    ),
    /superseded account/,
  );
  assert.equal(
    changedAccountPaths.some((path) => path.includes('perPage=20')),
    false,
  );
});

test('successful saves clear only submitted drafts whose fields were not edited during the save', () => {
  const submitted = { title: 'sent', description: '', completed: false };
  const newer = { ...submitted, description: 'typed during save' };
  const next = clearSubmittedTaskDrafts(
    { saved: submitted, editing: newer, other: newer },
    { saved: submitted, editing: submitted },
  );
  assert.equal(next.saved, undefined);
  assert.deepEqual(next.editing, newer);
  assert.deepEqual(next.other, newer);
});
