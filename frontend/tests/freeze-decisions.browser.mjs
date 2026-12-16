import assert from 'node:assert/strict';

// Called by the mocked, local task browser harness. Each row is a different assignment.
export async function verifyDecisions({ rows, company, requests, errors, viewport, switchRole,
  evaluate, select, buttonText, enterValue, tap, wait, until }) {
  const path = '/api/tasks/reschedule-requests';
  const scoped = '/tasks?view=freeze&company=' + encodeURIComponent(company.id);
  const list = select('section[aria-label="Reschedule requests"]');
  const item = (row) => `Array.from((${list})?.querySelectorAll('li') ?? [])
    .find(node => node.querySelector('h3')?.textContent === ${JSON.stringify(row.taskTitle)})`;
  const contains = (row, text) => `(${item(row)})?.innerText.includes(${JSON.stringify(text)})`;
  const control = (row, selector) => `(${item(row)})?.querySelector(${JSON.stringify(selector)})`;
  const actions = (row) => requests.filter((call) => call.method === 'POST' && call.path === path + '/' + row.id + '/decision');
  const atStage = async (row, text) => wait(`(${list})?.getAttribute('aria-busy') === 'false' && ${contains(row, text)}`);
  const stage = select('select[aria-label="Approval stage"]');
  const scope = select('select[aria-label="Request scope"]');
  const keys = new Set();

  async function decide(row, action, { message, doubleClick = false } = {}) {
    await wait(`!!(${control(row, 'fieldset:not(:disabled)')})`);
    const before = actions(row).length;
    const revision = row.revision;
    if (action === 'REJECT') await tap(buttonText(item(row), 'Reject'));
    if (message !== undefined) {
      const textarea = control(row, 'textarea');
      await wait(`!!(${textarea})`);
      assert.equal(await evaluate(`(${textarea}).value`), '');
      // Disallow both a blank input and whitespace-only input.
      const submit = control(row, 'form button[type="submit"]');
      await tap(submit);
      assert.equal(await evaluate(`(${textarea}).validity.valueMissing`), true);
      await enterValue(textarea, '   ');
      await tap(submit);
      await wait(contains(row, 'Enter a message.'));
      assert.equal(actions(row).length, before);
      await enterValue(textarea, '  ' + message + '  ');
    }
    const button = action === 'APPROVE' ? buttonText(item(row), 'Approve') : control(row, 'form button[type="submit"]');
    if (doubleClick) {
      await evaluate(`(() => { const button = ${button}; button.click(); button.click(); })()`);
    } else await tap(button);
    await until(() => actions(row).slice(before).some((call) => call.finished), row.taskTitle + ' ' + action);
    const sent = actions(row).slice(before);
    assert.equal(sent.length, 1, row.taskTitle + ' sent a single decision');
    const [{ scope: actualScope, body }] = sent;
    const { idempotencyKey, ...decision } = body;
    assert.equal(actualScope, row.companyId);
    assert.deepEqual(decision, { action, revision, ...(message !== undefined ? { message } : {}) });
    assert.ok(typeof idempotencyKey === 'string' && idempotencyKey.length > 0);
    assert.ok(!keys.has(idempotencyKey), 'Different decision intents receive distinct keys');
    keys.add(idempotencyKey);
  }

  await viewport(1366);
  await switchRole('supervisor', scoped);
  await atStage(rows.approve, 'Awaiting Supervisor');
  await decide(rows.approve, 'APPROVE', { doubleClick: true });
  await atStage(rows.approve, 'Awaiting Admin');
  assert.equal(await evaluate(`Boolean(${control(rows.approve, 'fieldset')})`), false);
  await decide(rows.reject, 'REJECT', { message: 'The delivery deadline is fixed.' });
  await wait(`!(${item(rows.reject)})`);
  await enterValue(scope, 'history');
  await atStage(rows.reject, 'Rejected by Supervisor');
  await enterValue(scope, 'open');
  await atStage(rows.returned, 'Awaiting Supervisor');
  await decide(rows.returned, 'APPROVE');
  await atStage(rows.returned, 'Awaiting Admin');

  const beforeStale = requests.length;
  await decide(rows.stale, 'APPROVE');
  await wait("document.body.innerText.includes('Current stage: Awaiting Admin')");
  await atStage(rows.stale, 'Awaiting Admin');
  assert.ok(requests.slice(beforeStale).some((call) => call.path === path && call.method === 'GET'
    && call.scope === company.id && call.query.scope === 'all'), 'Conflict rereads the current company');
  assert.equal(await evaluate(`Boolean(${control(rows.stale, 'fieldset')})`), false);
  console.log('Supervisor decisions, duplicate submission, request history and stale-revision reread passed.');

  await switchRole('admin', scoped);
  await atStage(rows.approve, 'Awaiting Admin');
  const beforeFilter = requests.length;
  await enterValue(stage, 'PENDING_ADMIN');
  await atStage(rows.approve, 'Awaiting Admin');
  await until(() => requests.slice(beforeFilter).some((call) => call.path === path && call.finished
    && call.scope === company.id && call.query.stage === 'PENDING_ADMIN'), 'Stage filter sends the selected company');
  await decide(rows.approve, 'APPROVE');
  await wait(`!(${item(rows.approve)})`);
  const returnMessage = 'Confirm the dispatch handover with the requester.';
  await decide(rows.returned, 'REJECT', { message: returnMessage });
  await wait(`!(${item(rows.returned)})`);
  await enterValue(stage, '');
  await atStage(rows.approve, 'Approved – Frozen');
  await atStage(rows.returned, 'Returned to Supervisor');
  assert.equal(await evaluate(`Boolean(${control(rows.returned, 'fieldset')})`), false);
  console.log('Admin approval, return with required message, stage filter and company scope passed.');

  await switchRole('supervisor', scoped);
  await atStage(rows.returned, 'Returned to Supervisor');
  await wait(contains(rows.returned, returnMessage));
  const reply = 'Priya will hand over the count before dispatch.';
  await decide(rows.returned, 'REPLY', { message: reply });
  await wait("document.body.innerText.includes('The assignment has returned to Active Tasks.')");
  await enterValue(scope, 'history');
  await atStage(rows.returned, 'Returned to employee');
  await wait(contains(rows.returned, reply));

  await switchRole('employee', scoped);
  await atStage(rows.approve, 'Approved – Frozen');
  assert.equal(await evaluate(`(${list}).querySelectorAll('fieldset,textarea,button').length`), 0);
  await enterValue(scope, 'history');
  await atStage(rows.returned, 'Returned to employee');
  await wait(contains(rows.returned, reply));
  assert.equal(await evaluate(contains(rows.returned, returnMessage)), false);
  assert.deepEqual(errors, []);
  console.log('Supervisor reply and read-only employee history passed.');
}
