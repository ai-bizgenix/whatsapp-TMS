import assert from 'node:assert/strict';

// Run against a loopback Next preview with task-forwarding.browser.mjs --dashboards-only.
export function createDashboardFixture({ company, satelliteCompany, supervisor, priya, meera, dispatch }) {
  const date = '2026-12-15';
  const person = ({ id, name }) => ({ id, name });
  const report = { id: 'report-1', taskId: 'progress', title: 'Dispatch verification', date, supervisorName: supervisor.name };
  const returned = { ...report, id: 'report-2', title: 'Delivery follow-up', taskId: 'handoff' };
  let unavailableCompany;
  let firstLoad;

  async function response(role, scope, method) {
    assert.equal(method, 'GET');
    assert.ok(scope === company.id || (role === 'admin' && scope === satelliteCompany.id));
    if (firstLoad) await firstLoad;
    if (scope === unavailableCompany) {
      return [503, { message: 'Test service unavailable' }];
    }
    const empty = scope === satelliteCompany.id;
    const tasks = empty ? { inProgress: 0, completed: 0, overdue: 0 } : { inProgress: 12, completed: 7, overdue: 2 };
    if (role === 'admin') return [200, {
      companyId: scope, role: 'ADMIN', tasks,
      reporting: {
        date, submittedSupervisors: empty ? [] : [{ ...person(supervisor), employeeId: supervisor.id }],
        missingSupervisors: [], missingDepartments: empty ? [] : [{ ...person(dispatch), employees: [person(meera)] }],
      },
      pending: {
        awaitingReview: empty ? [] : [report], returned: empty ? [] : [returned],
        reschedules: empty ? [] : [{ id: 'pending-request', title: 'Confirm dispatch date', taskId: 'progress' }],
      },
      repeat: { active: empty ? 0 : 3, paused: empty ? 0 : 1 },
    }];
    assert.equal(role, 'supervisor');
    const review = { ...report, employeeName: priya.name };
    return [200, {
      role: 'SUPERVISOR', companyId: scope, tasks: { ...tasks, temporaryAssignments: 3 },
      reporting: {
        date, submittedEmployees: [person(priya)], missingEmployees: [person(meera)],
        noEligibleEmployees: [{ id: 'employee-ordinary', name: 'Amir Das' }],
      },
      reviews: { awaiting: [review], rejected: [], resubmitted: [{ ...review, ...returned }] },
      report: { date: '2026-12-16', submittedAt: null, followUpPending: false, pendingDecisions: [], returned: [returned] },
    }];
  }

  async function verify({ navigate, switchRole, viewport, evaluate, wait, until, select, click, enterValue, screenshot, requests, errors }) {
    const headings = "Array.from(document.querySelectorAll('.workspace-content section h2'), h => h.textContent.trim())";
    const fits = 'document.documentElement.scrollWidth <= innerWidth + 1';
    const companySelect = select('select[aria-label="Company"]');
    const links = () => evaluate("Array.from(document.querySelectorAll('.workspace-content section a'), a => a.getAttribute('href'))");
    const numbers = () => evaluate("document.querySelector('.workspace-content').innerText");
    const targets = (paths) => paths.map((path) => new URL(path, 'http://localhost'));
    const hasPath = (urls, pathname) => urls.some((url) => url.pathname === pathname);
    const hasParam = (urls, key, value) => urls.some((url) => url.searchParams.get(key) === value);
    const adminSections = ["Yesterday's Reporting", 'Pending Actions', 'Task Overview', 'Repeat Tasks'];
    const supervisorSections = ["Yesterday's Employee Reporting", 'Pending Employee Reviews', 'Supervisor Report', 'Task Overview'];
    let release;
    firstLoad = new Promise((resolve) => { release = resolve; });
    await viewport(1440);
    await navigate('/dashboard');
    try {
      await wait("document.querySelector('.workspace-content [role=status]')?.textContent.includes('Loading dashboard')");
    } finally {
      firstLoad = undefined;
      release();
    }
    await wait(headings + '.length === 4');
    const normalized = async () => (await evaluate(headings)).map((s) => s.replaceAll('’', "'"));
    assert.deepEqual(await normalized(), adminSections);
    const admin = targets(await links());
    assert.ok(hasPath(admin, '/employees/' + supervisor.id));
    assert.ok(hasPath(admin, '/employees/' + meera.id));
    assert.ok(admin.some((u) => u.searchParams.get('requestId') === 'pending-request' && u.searchParams.get('view') === 'freeze'));
    assert.ok(hasParam(admin, 'taskId', report.taskId));
    assert.ok(hasPath(admin, '/tasks/repeat'));
    assert.ok(admin.every((u) => u.pathname === '/tasks/repeat' || u.searchParams.get('company') === company.id));
    await screenshot('admin-dashboard-desktop');
    await viewport(360);
    await wait("document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().right <= 1");
    assert.ok(await evaluate(fits));
    await screenshot('admin-dashboard-mobile');

    unavailableCompany = satelliteCompany.id;
    await enterValue(companySelect, satelliteCompany.id);
    await wait("document.querySelector('[role=alert]')?.textContent.includes('Unable to load this dashboard')");
    assert.doesNotMatch(await numbers(), /Dispatch verification/);
    unavailableCompany = undefined;
    await click("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Try again')");
    await wait(headings + '.length === 4');
    assert.doesNotMatch(await numbers(), /Dispatch verification|Preview Supervisor/);
    assert.ok(!(await links()).some((path) => path.includes('pending-request')));
    await click(select('.workspace-content a[href="/tasks/repeat"]'));
    await wait("location.pathname === '/tasks/repeat' && document.body.innerText.includes('No repeat tasks in this workspace.')");
    assert.equal(requests.findLast((r) => r.path === '/api/task-recurrences').scope, satelliteCompany.id);
    await evaluate('history.back()');
    await wait(headings + '.length === 4');
    await enterValue(companySelect, company.id);
    await wait("document.querySelector('a[href*=\"requestId=pending-request\"]') !== null");
    assert.deepEqual([...new Set(requests.filter((r) => r.path === '/api/dashboard/overview').map((r) => r.scope))], [company.id, satelliteCompany.id]);

    await switchRole('supervisor', '/dashboard');
    await wait(headings + '.length === 4');
    assert.deepEqual(await normalized(), supervisorSections);
    assert.ok(await evaluate(fits));
    const supervisorLinks = targets(await links());
    for (const id of [priya.id, meera.id, 'employee-ordinary']) assert.ok(hasPath(supervisorLinks, '/employees/' + id));
    assert.ok(hasParam(supervisorLinks, 'taskId', returned.taskId));
    assert.ok(supervisorLinks.every((u) => ['/employees/', '/tasks'].some((start) => u.pathname.startsWith(start))));
    assert.ok(supervisorLinks.every((u) => u.searchParams.get('company') === company.id));
    assert.ok(supervisorLinks.some((u) => u.hash === '#supervisor-daily-report'));
    await wait("document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().right <= 1");
    await screenshot('supervisor-dashboard-mobile');
    await viewport(1280);
    await wait("document.querySelector('.dashboard-sidebar')?.getBoundingClientRect().left === 0");
    assert.ok(await evaluate(fits));
    await screenshot('supervisor-dashboard-desktop');
    await click(select('.workspace-content a[href*="taskId=progress"]'));
    await wait("location.pathname === '/tasks' && !!document.querySelector('.workspace-content a[href*=\"/tasks/progress/edit\"]')");
    assert.equal(await evaluate("new URLSearchParams(location.search).get('taskId')"), 'progress');
    await until(() => requests.some((r) => r.path === '/api/tasks/progress' && r.scope === company.id && r.finished), 'scoped task detail request');
    assert.deepEqual(errors, []);
    console.log('PASS: four sections for both roles, scoped company switch, failed load and retry, empty company, navigation targets, and mobile/desktop widths.');
  }
  return { response, verify };
}
