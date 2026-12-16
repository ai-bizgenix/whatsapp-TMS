import assert from 'node:assert/strict';

export function addTemporaryReviewItems(items, original) {
  const reports = ['Casey Porter', 'Morgan Runner'].map((name, index) => ({
    ...original,
    id: `d007a000-aaaa-4bbb-8ccc-12345678911${index}`,
    assignmentId: `temporary-assignment-${index}`,
    temporaryEmployeeId: `temporary-worker-${index}`,
    temporaryEmployeeName: name,
    progressUpdateId: `temporary-update-${index}`,
    note: ['Packed 12 cartons.', 'Counted 7 labels.'][index],
    hasPhoto: index === 0,
    photoWebViewLink: null,
    events: [],
  }));
  items.push(...reports);
  return reports;
}

export function temporaryReviewResponse(items, role, path, method, body, image, event) {
  const item = items.find((entry) => entry.temporaryEmployeeId && (
    path === `/api/tasks/hierarchy/items/${entry.id}/photo` || entry.id === body?.itemId
  ));
  if (!item) return;
  if (method === 'GET') return item.hasPhoto ? [200, image, 'image/png'] : [404, {}];
  assert.equal(path, '/api/tasks/hierarchy/rejections');
  assert.equal(method, 'POST');
  assert.equal(body.revision, item.revision);
  const admin = role === 'admin';
  assert.equal(item.stage, admin ? 'ADMIN_REVIEW' : 'SUPERVISOR_REVIEW');
  item.stage = admin ? 'SUPERVISOR_REWORK' : 'EMPLOYEE_REWORK';
  item.revision += 1;
  item.events.push(event(item, admin ? 'ADMIN_REJECTED' : 'SUPERVISOR_REJECTED', role.toUpperCase(), body.remark));
  return [200, { items: [item] }];
}

export async function verifyTemporaryReview({ role, original, reports, companyId, requests, errors,
  viewport, navigate, evaluate, wait, tap, enterValue, until, send, screenshot }) {
  const admin = role === 'admin';
  const attr = admin ? 'data-admin-review-item' : 'data-review-evidence';
  const card = (item) => `document.querySelector('[${attr}="${item.id}"]')`;
  const element = (item, selector) => `(${card(item)})?.querySelector(${JSON.stringify(selector)})`;
  await navigate('/tasks');
  for (const width of [1366, 375]) {
    await viewport(width);
    await wait([original, ...reports].map((item) =>
      `(${card(item)})?.innerText.includes(${JSON.stringify(item.note)})`).join(' && '));
    for (const report of reports) {
      const body = await evaluate(`(${card(report)}).innerText`);
      assert.ok(body.includes(report.employeeName) && body.includes(report.temporaryEmployeeName));
      assert.ok(!body.includes(original.note) && !body.includes(reports.find((other) => other !== report).note));
    }
    assert.equal(await evaluate(`Boolean(${element(reports[1], 'button[aria-label*=photo]')})`), false);
    await evaluate(`(${card(reports[0])}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await wait("!document.getAnimations().some((animation) => animation.playState === 'running' && animation.effect?.getTiming().iterations === 1)");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot(`${role}-temporary-report-review-${width === 375 ? 'mobile' : 'desktop'}`);
  }
  const [photoReport, returnedReport] = reports;
  await tap(element(photoReport, 'button[aria-label*=photo]'), true);
  await until(() => requests.some(({ path, scope, finished }) =>
    path === `/api/tasks/hierarchy/items/${photoReport.id}/photo` && scope === companyId && finished),
  'Original submitted photo fetched for the chosen temporary assignment');
  let photoTab;
  await until(async () => {
    photoTab = (await send('Target.getTargets')).targetInfos.find(({ type, url }) => type === 'page' && url.startsWith('blob:'));
    return Boolean(photoTab);
  }, 'Original submitted photo opens in a new tab');
  await send('Target.closeTarget', { targetId: photoTab.targetId });

  const remark = 'Please check the seven labels.';
  await tap(element(returnedReport, 'button[aria-label="Not Approve"]'));
  await wait(`Boolean(${element(returnedReport, 'form textarea')})`);
  await enterValue(element(returnedReport, 'form textarea'), remark);
  await tap(element(returnedReport, 'form button[type=submit]'));
  await wait(`(${card(returnedReport)})?.innerText.includes(${JSON.stringify(remark)}) && !(${element(returnedReport, 'form')})`);
  const rejections = requests.filter(({ method, path }) => method === 'POST' && path === '/api/tasks/hierarchy/rejections');
  assert.equal(rejections.length, 1);
  assert.equal(rejections[0].body.itemId, returnedReport.id);
  assert.equal(rejections[0].scope, companyId);
  assert.equal(returnedReport.stage, admin ? 'SUPERVISOR_REWORK' : 'EMPLOYEE_REWORK');
  assert.equal(photoReport.stage, original.stage);
  assert.deepEqual(errors, []);
}
