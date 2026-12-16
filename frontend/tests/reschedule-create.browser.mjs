import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const day = (offset) => calendar.format(Date.now() + offset * 86_400_000);

export function createRescheduleChecks({ companyId, task }) {
  const attempts = [];
  const frozen = new Set();
  let enabled = false;
  let dailyReads = 0;
  let dailyWrites = 0;
  const ownId = '814fc911-67f5-4314-a635-f100c09011b1';
  const collectedId = '55684351-02d0-469d-8d7b-f025bb5c7541';
  const unavailableId = '39852ab6-27c5-41ba-8815-cf84219d88fb';
  const temporaryWorkers = ['Sam', 'Nina', 'Ana'].map((name, index) => ({
    name, id: 'worker-' + name, assignmentId: 'assignment-' + name, assignmentType: 'TEMPORARY',
    status: 'IN_PROGRESS', active: true, canRequestReschedule: index < 2, canRecordProgress: index < 2,
    reporting: index === 0 ? { collectorEmployeeId: null, revision: 1, submitted: false } : null,
  }));
  function report(assignmentId, name, allowed) {
    return {
      assignmentId, temporaryEmployeeId: 'worker-' + assignmentId, temporaryEmployeeName: name,
      status: 'IN_PROGRESS', revision: 1, submitted: false, awaitingDailySubmission: false,
      hierarchyCompleted: false, frozen: frozen.has(assignmentId), canRequestReschedule: allowed && !frozen.has(assignmentId),
    };
  }

  async function mock(url, method, body, scope) {
    if (!enabled) return;
    const path = url.pathname;
    if (path === '/api/tasks' && url.searchParams.get('openOnly') === 'true') {
      assert.equal(scope, companyId);
      return [200, { items: [{
        ...task, forwardedByMe: true, assignedEmployeeIds: [], assignedEmployees: [],
        temporaryEmployees: temporaryWorkers.map((worker) => ({ ...worker, frozen: frozen.has(worker.assignmentId) })),
        forwardedTemporaryAssignments: temporaryWorkers.map(({ id, assignmentId, name }) => ({ temporaryEmployeeId: id, assignmentId, name })),
      }], total: 1, page: 1, perPage: 25 }];
    }
    if (path === '/api/tasks' && url.searchParams.get('employeeTab') === 'active') {
      assert.equal(scope, companyId);
      return [200, { items: [{
        ...task, ownAssignmentId: ownId, ownAssignmentFrozen: frozen.has(ownId), ownAssignmentStatus: 'IN_PROGRESS',
        canRequestReschedule: !frozen.has(ownId), reportingAssignments: [
          report(collectedId, 'Ravi Sharma', true), report(unavailableId, 'Ana Rao', false),
        ],
      }], total: 1, page: 1, perPage: 25 }];
    }
    if (path === '/api/tasks/daily-update/submit') {
      dailyWrites++;
      return [400, { message: 'Unexpected Daily Submit.' }];
    }
    if (path === '/api/tasks/daily-update') {
      assert.equal(method, 'GET');
      assert.equal(scope, companyId);
      dailyReads++;
      return [200, {
        localDate: day(0), nextRolloverAt: day(1) + 'T00:00:00+05:30', status: 'NOT_SUBMITTED',
        eligibleTaskCount: 3 - frozen.size, updatedTaskCount: 0, pendingTaskCount: 3 - frozen.size,
        canSubmit: false, receipt: null, latestUpdates: [], latestReportingUpdates: [],
      }];
    }
    if (method !== 'POST' || !path.endsWith('/reschedule-requests')) return;
    assert.equal(scope, companyId);
    const assignment = path.split('/').at(-2);
    assert.ok([ownId, collectedId, temporaryWorkers[1].assignmentId].includes(assignment));
    assert.equal(path, '/api/tasks/' + task.id + '/assignments/' + assignment + '/reschedule-requests');
    const payload = typeof body === 'string' ? JSON.parse(body) : body;
    assert.deepEqual(Object.keys(payload).sort(), ['idempotencyKey', 'reason', 'requestedDate']);
    assert.match(payload.idempotencyKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    attempts.push({ assignment, ...payload });
    if (attempts.length === 1) return [503, { message: 'Please retry the saved request.' }];
    await delay(150);
    frozen.add(assignment);
    return [201, { id: 'hold-' + assignment, companyId, taskId: task.id, assignmentId: assignment,
      stage: 'PENDING_SUPERVISOR', revision: 1, allowedActions: [], reason: payload.reason, requestedDate: payload.requestedDate }];
  }

  async function run({ viewport, wait, evaluate, select, buttonText, field, enterValue, switchRole, screenshot }) {
    enabled = true;
    try {
      await viewport(1366);
      await switchRole('employee', '/tasks');
      const action = (name) => select('button[aria-label="Request Reschedule for ' + name + '"]');
      const dialog = select('dialog[open]');
      const submit = buttonText(dialog, 'Submit Request');
      const reason = field('Reason', 'textarea');
      const date = field('New expected date');
      const click = (target) => evaluate('(' + target + ').click()');
      await wait('!!(' + action(task.title) + ') && !!(' + action('Ravi Sharma') + ')');
      assert.equal(await evaluate('!!(' + action('Ana Rao') + ')'), false);
      await click(action(task.title));
      await wait('!!(' + date + ')');
      const requested = day(4);
      await enterValue(date, requested);
      await enterValue(reason, '  Delivery due next week.  ');
      await click(submit);
      await wait("document.querySelector('dialog [role=alert]')?.textContent.includes('retry')");
      assert.equal(await evaluate('(' + reason + ').value'), '  Delivery due next week.  ');
      assert.equal(await evaluate('(' + date + ').value'), requested);
      await evaluate('(' + submit + ').click(); (' + submit + ').click()');
      await wait('!(' + dialog + ') && !(' + action(task.title) + ') && !!(' + action('Ravi Sharma') + ')');
      assert.equal(attempts.length, 2);
      assert.deepEqual(attempts[1], attempts[0]);
      const nextDate = day(5);
      await click(action('Ravi Sharma'));
      await enterValue(date, nextDate);
      await enterValue(reason, 'Report due Tuesday.');
      await click(submit);
      await wait('!(' + dialog + ') && !(' + action('Ravi Sharma') + ') && document.body.innerText.includes("0/1")');
      assert.equal(attempts.length, 3);
      assert.deepEqual([...frozen], [ownId, collectedId]);
      assert.equal(attempts[1].reason, 'Delivery due next week.');
      assert.equal(attempts[2].requestedDate, nextDate);
      assert.notEqual(attempts[1].idempotencyKey, attempts[2].idempotencyKey);
      assert.ok(dailyReads >= 3);
      assert.equal(dailyWrites, 0);

      await switchRole('supervisor', '/tasks');
      for (const width of [1366, 360]) {
        await viewport(width);
        await wait(`innerWidth === ${width} && !!(${action('Sam')}) && !!(${action('Nina')})`);
        const layout = await evaluate(`(() => {
          const button = ${action('Sam')};
          const row = button.closest('[data-supervisor="true"]');
          const title = row.querySelector('h2').parentElement;
          const serial = row.querySelector('[class*="taskNumber"]');
          const calendar = button.getBoundingClientRect();
          const badge = row.querySelector('[data-update-assignee] span');
          const forwarded = Array.from(title.querySelectorAll('span')).find(el => el.textContent === 'FORWARDED');
          return {
            iconOnly: !!button.querySelector('svg') && !button.textContent.trim() && calendar.width >= 44 && calendar.height >= 44,
            position: innerWidth >= 768 ? title.contains(button) && title.getBoundingClientRect().right - calendar.right < 50
              : serial.parentElement.contains(button) && calendar.top >= serial.getBoundingClientRect().bottom - 1,
            badge: badge?.textContent === 'Temporary' && !!forwarded &&
              getComputedStyle(badge).backgroundColor !== getComputedStyle(forwarded).backgroundColor,
            unavailable: !(${action('Ana')}),
            fits: document.documentElement.scrollWidth <= innerWidth,
          };
        })()`);
        assert.deepEqual(layout, { iconOnly: true, position: true, badge: true, unavailable: true, fits: true });
        await wait("!document.getAnimations().some(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations === 1)");
        await screenshot('supervisor-calendar-' + width);
        await click(action('Nina'));
        await wait('(' + dialog + ')?.innerText.includes("Nina")');
        if (width === 1366) await click(buttonText(dialog, 'Cancel'));
      }
      await enterValue(date, day(6));
      await enterValue(reason, 'Allow time for this assignment.');
      await click(submit);
      await wait('!(' + dialog + ') && !(' + action('Nina') + ') && !!(' + action('Sam') + ')');
      assert.equal(attempts.at(-1).assignment, temporaryWorkers[1].assignmentId);
    } finally {
      enabled = false;
    }
  }
  return { mock, run };
}
