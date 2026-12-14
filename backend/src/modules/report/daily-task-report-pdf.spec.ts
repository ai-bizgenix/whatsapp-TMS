import * as PDFDocument from 'pdfkit';
import type {
  DailyTaskHierarchyUpdate,
  DailyTaskReportData,
  DailyTaskReportTask,
} from './daily-task-report-data';
import { renderDailyTaskReportPdf } from './daily-task-report-pdf';

const report: DailyTaskReportData = {
  code: 'PSA',
  companyId: '00000000-0000-0000-0000-000000000001',
  companyName: 'Paras Saree Art',
  reportDate: '2026-12-07',
  tasks: [],
};

const task: DailyTaskReportTask = {
  id: '00000000-0000-0000-0000-000000000002',
  title: 'Pack the orders',
  description: 'Verify product condition before packing.',
  status: 'IN_PROGRESS',
  originalAssigner: 'Priya',
  originalAssigneeNames: ['Amit'],
  assignmentChains: [['Amit', 'Rahul', 'Suresh']],
  updates: [],
  updateText: 'No Update',
};

const employeeUpdate: DailyTaskHierarchyUpdate = {
  id: 'employee-progress',
  reviewItemId: 'first-review',
  assignmentId: 'first-assignment',
  role: 'EMPLOYEE',
  personName: 'Amit',
  employeeName: 'Amit',
  note: 'Counted and photographed the original parcels.',
  occurredAt: '2026-12-07T05:00:00.000Z',
  stage: 'ADMIN_REVIEW',
  kind: 'PROGRESS',
  photoUpdateId: null,
};

afterEach(() => jest.restoreAllMocks());

describe('renderDailyTaskReportPdf', () => {
  it('prints temporary assignment status, Supervisor and notes in the existing report columns', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            originalAssigneeNames: [],
            assignmentChains: [],
            temporaryAssignments: [
              {
                name: 'Tanu Patil',
                supervisorName: 'Sagar Shah',
                status: 'COMPLETED',
                historical: true,
                archived: true,
              },
            ],
            updateText:
              'Sagar Shah for Tanu Patil (Temporary): Packed the parcels.',
          },
        ],
      },
      jest.fn(),
    );
    const text = drawText.mock.calls
      .map(([value]) => value)
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(text).toContain('Assigned by Priya');
    expect(text).toContain(
      'Previously assigned to Tanu Patil (Temporary · Archived · Completed)',
    );
    expect(text).toContain('Supervisor Sagar Shah');
    expect(text).toContain('Packed the parcels.');
    expect(text).not.toContain('Assigned to Unknown');
  });

  it('renders an empty A4 landscape report with both sections and five headers', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const photoUrl = jest.fn();
    const pdf = await renderDailyTaskReportPdf(report, photoUrl);
    const text = drawText.mock.calls.map(([value]) => value).join(' ');
    expect(pdf.subarray(0, 8).toString()).toMatch(/^%PDF-/);
    expect(pdf.toString('latin1')).toContain('/MediaBox [0 0 841.89 595.28]');
    expect(text).toContain('TMS Daily Task Report');
    expect(text).toMatch(/Paras Saree Art.*PSA.*Report date 07-12-2026/);
    expect(text).toContain(
      'S/No. Tasks Assigned to / Forwarded to Comments / Updates Others',
    );
    expect(text).toContain('IN PROGRESS No tasks COMPLETED TODAY No tasks');
    for (const heading of ['IN PROGRESS', 'COMPLETED TODAY']) {
      expect(drawText).toHaveBeenCalledWith(
        heading,
        expect.any(Number),
        expect.any(Number),
        expect.objectContaining({ fill: true, stroke: true }),
      );
    }
    expect(photoUrl).not.toHaveBeenCalled();
  });

  it('renders bold original assignment names and forwarding paths without a task status', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          task,
          {
            ...task,
            id: '00000000-0000-0000-0000-000000000003',
            originalAssigneeNames: ['Divya'],
            assignmentChains: [['Divya']],
          },
        ],
      },
      jest.fn(),
    );
    const text = drawText.mock.calls.map(([value]) => value).join('');
    expect(text).toContain(
      'Assigned by PriyaAssigned to Amit → Rahul → Suresh',
    );
    expect(text).toContain('Assigned to Divya');
    expect(text.match(/\bAmit\b/g)).toHaveLength(1);
    expect(text).not.toContain('Originally assigned to');
    expect(text).not.toContain('Status IN_PROGRESS');
    const assignedBy = drawText.mock.calls.find(
      ([value]) => value === 'Assigned by ',
    );
    const assignedTo = drawText.mock.calls.find(
      ([value]) => value === 'Assigned to ',
    );
    expect(assignedBy?.at(2)).not.toBe(assignedTo?.at(2));
    for (const label of [assignedBy, assignedTo]) {
      expect(label?.at(3)).not.toEqual(
        expect.objectContaining({ stroke: true }),
      );
    }
    for (const name of ['Priya', 'Amit', 'Rahul', 'Suresh', 'Divya']) {
      expect(drawText).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^\\s*${name}\\s*$`)),
        expect.any(Number),
        expect.any(Number),
        expect.objectContaining({ fill: true, stroke: true }),
      );
    }
    expect(pdf.toString('latin1')).toContain('NotoSansMath-Regular');
  });

  it('embeds the exact Drive viewer URL and legacy photo link in the Others column', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const drawLink = jest.spyOn(PDFDocument.prototype, 'link');
    const driveUrl =
      'https://drive.google.com/file/d/report-photo/view?resourcekey=0-key%2Dwith%2Dencoding&usp=sharing';
    const drivePhoto = {
      personName: 'Amit',
      note: null,
      photoUpdateId: '00000000-0000-0000-0000-000000000004',
      photoWebViewLink: driveUrl,
    };
    const legacyUpdateId = '00000000-0000-0000-0000-000000000003';
    const legacyUrl = `https://tms.example.test/api/reports/photos/${report.companyId}/${task.id}/${legacyUpdateId}`;
    const photoUrl = jest.fn(() => legacyUrl);

    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            updates: [
              drivePhoto,
              drivePhoto,
              {
                personName: 'Rahul',
                note: null,
                photoUpdateId: legacyUpdateId,
              },
            ],
          },
        ],
      },
      photoUrl,
    );

    const othersColumn = drawText.mock.calls.find(
      ([value]) => value === 'Others',
    );
    expect(othersColumn).toBeDefined();
    const othersX = othersColumn?.[1];
    expect(
      drawText.mock.calls.filter(
        ([value, x]) => value === 'View photo' && x === othersX,
      ),
    ).toHaveLength(2);
    expect(drawLink.mock.calls.map(([x, , , , url]) => [x, url])).toEqual([
      [othersX, driveUrl],
      [othersX, legacyUrl],
    ]);
    expect(photoUrl).toHaveBeenCalledTimes(1);
    expect(photoUrl).toHaveBeenCalledWith(task.id, legacyUpdateId);
    const output = pdf.toString('latin1');
    expect(output.match(/\/Subtype \/Link\b/g)).toHaveLength(2);
    expect(output).toContain(`/URI (${driveUrl})`);
    expect(output).toContain(`/URI (${legacyUrl})`);
  });

  it('renders distinct role strips and associates each original photo with its review cycle', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const drawFill = jest.spyOn(PDFDocument.prototype, 'fill');
    const drawLink = jest.spyOn(PDFDocument.prototype, 'link');
    const drive = 'https://drive.google.com/file/d/first-photo/view';
    const photoUrl = jest.fn(
      (_taskId: string, updateId: string) =>
        `https://tms.example.test/api/reports/photos/company/task/${updateId}`,
    );
    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            updateText: 'Former assignee: Legacy text stays in the report.',
            updates: [
              {
                personName: 'Amit',
                note: null,
                photoUpdateId: 'first-photo',
                photoWebViewLink: drive,
              },
            ],
            hierarchyUpdates: [
              {
                ...employeeUpdate,
                photoUpdateId: 'first-photo',
                photoWebViewLink: drive,
              },
              {
                ...employeeUpdate,
                id: 'supervisor-message',
                role: 'SUPERVISOR',
                kind: 'SUPERVISOR_UPDATE',
                personName: 'Neha',
                note: 'Supervisor verified the inventory.',
              },
              {
                ...employeeUpdate,
                id: 'second-progress',
                reviewItemId: 'second-review',
                assignmentId: 'second-assignment',
                employeeName: 'Kavya',
                personName: 'Kavya',
                note: 'Packed the fragile parcels.',
                kind: 'COMPLETED',
                stage: 'EMPLOYEE_REWORK',
                photoUpdateId: 'second-photo',
              },
              {
                ...employeeUpdate,
                id: 'admin-rejection',
                reviewItemId: 'second-review',
                assignmentId: 'second-assignment',
                role: 'ADMIN',
                kind: 'ADMIN_REJECTED',
                personName: 'Priya',
                employeeName: 'Kavya',
                note: 'Recheck the seals on the fragile parcels.',
                stage: 'EMPLOYEE_REWORK',
              },
              {
                ...employeeUpdate,
                id: 'employee-quick-update-before-submission',
                reviewItemId: null,
                assignmentId: 'third-assignment',
                personName: 'Dev',
                employeeName: 'Dev',
                note: 'Checked the loading list before day submission.',
                stage: null,
              },
            ],
          },
        ],
      },
      photoUrl,
    );

    const text = drawText.mock.calls.map(([value]) => value).join(' ');
    expect(text).toContain('Former assignee: Legacy text stays in the report.');
    expect(text).toContain(
      'Employee update · Amit Review 1 · Working · 7 Dec 2026, 10:30 am IST · Stage Admin review',
    );
    expect(text).toContain('Supervisor update · Neha Review 1 · For Amit');
    expect(text).toContain('Employee update · Kavya Review 2 · Done');
    expect(text).toContain('Admin rejection · Priya Review 2 · For Kavya');
    expect(text.match(/Stage Returned to employee/g)).toHaveLength(1);
    expect(text.match(/Stage Admin review/g)).toHaveLength(1);
    expect(text).toContain('Counted and photographed the original parcels.');
    expect(text).toContain('Supervisor verified the inventory.');
    expect(text).toContain('Recheck the seals on the fragile parcels.');
    expect(text).toContain('Employee update · Dev Working ·');
    expect(text).toContain('Checked the loading list before day submission.');
    for (const fill of ['#eef5ff', '#edf8ef', '#fbeef1']) {
      expect(drawFill).toHaveBeenCalledWith(fill);
    }

    const othersX = drawText.mock.calls.find(
      ([value]) => value === 'Others',
    )?.[1];
    const firstPhotoY = drawText.mock.calls.find(
      ([value]) => value === 'Employee update · Amit',
    )?.[2];
    const secondPhotoY = drawText.mock.calls.find(
      ([value]) => value === 'Employee update · Kavya',
    )?.[2];
    expect(drawLink.mock.calls.map(([x, y]) => [x, y])).toEqual([
      [othersX, firstPhotoY],
      [othersX, secondPhotoY],
    ]);
    expect(photoUrl.mock.calls).toEqual([
      [task.id, 'first-photo', drive],
      [task.id, 'second-photo', undefined],
    ]);
    expect(pdf.toString('latin1').match(/\/Subtype \/Link\b/g)).toHaveLength(2);
  });

  it.each([
    'http://drive.google.com/file/d/photo/view',
    'https://drive.google.com.invalid/file/d/photo/view',
    'https://drive.google.com@malicious.test/file/d/photo/view',
    'https://user:pass@drive.google.com/file/d/photo/view',
  ])('omits a stored unsafe photo URL %s', async (unsafeUrl) => {
    const drawLink = jest.spyOn(PDFDocument.prototype, 'link');
    const legacyUrl = jest.fn(() => 'https://tms.example.test/legacy-photo');
    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            updates: [
              {
                personName: 'Amit',
                note: null,
                photoUpdateId: '00000000-0000-0000-0000-000000000003',
                photoWebViewLink: unsafeUrl,
              },
            ],
            hierarchyUpdates: [
              {
                ...employeeUpdate,
                photoUpdateId: 'hierarchy-photo',
                photoWebViewLink: unsafeUrl,
              },
            ],
          },
        ],
      },
      legacyUrl,
    );

    expect(pdf.toString('latin1')).not.toContain(unsafeUrl);
    expect(drawLink).not.toHaveBeenCalled();
    expect(legacyUrl).not.toHaveBeenCalled();
  });

  it('paginates long descriptions and notes, repeats headers, and adds photo annotations', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    const photoUrl = jest.fn(
      () => 'https://tms.example.test/api/reports/photos/company/task/update',
    );
    const updateId = '00000000-0000-0000-0000-000000000003';
    const longWord = 'a'.repeat(300);
    const paragraphs = Array.from(
      { length: 120 },
      (_, index) => `Update ${index}`,
    ).join('\n');
    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            description: `${longWord}\nDescription ends here.`,
            updateText: `Amit: ${paragraphs}\nकाम पूरा हुआ\nકામ પૂરું થયું`,
            updates: [
              { personName: 'Amit', note: paragraphs, photoUpdateId: updateId },
            ],
          },
          { ...task, title: 'Deliver the orders', status: 'COMPLETED' },
        ],
      },
      photoUrl,
    );
    const strings = drawText.mock.calls.map(([value]) => String(value));
    const text = strings.join(' ');
    expect(addPage.mock.calls.length).toBeGreaterThan(2);
    expect(
      strings.filter((value) => value === 'Comments / Updates'),
    ).toHaveLength(addPage.mock.calls.length);
    expect(strings.filter((value) => /^a+$/.test(value)).join('')).toBe(
      longWord,
    );
    expect(text).toContain('Description ends here.');
    expect(text).toContain('Update 119');
    expect(strings.join('')).toContain('काम पूरा हुआ');
    expect(strings.join('')).toContain('કામ પૂરું થયું');
    expect(text).toMatch(
      /\b1\b.*\b2 Deliver the orders Verify product condition/,
    );
    expect(text).not.toContain('Status COMPLETED');
    expect(strings).toContain('View photo');
    expect(strings).toContain('No Update');
    expect(photoUrl).toHaveBeenCalledWith(task.id, updateId);
    expect(pdf.toString('latin1')).toMatch(/\/Subtype \/Link/);
    expect(pdf.toString('latin1')).toContain(
      '/api/reports/photos/company/task/update',
    );
  });

  it('continues long role strips across pages and keeps the next role header with its note', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    const paragraphs = Array.from(
      { length: 96 },
      (_, index) => `Employee line ${index}`,
    ).join('\n');
    const longToken = 'z'.repeat(420);
    const supervisorStart = 'Supervisor first remark line.';
    const pdf = await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          {
            ...task,
            description: `${longToken}\nDescription still ends here.`,
            hierarchyUpdates: [
              {
                ...employeeUpdate,
                note: `${paragraphs}\nकाम पूरा हुआ\nકામ પૂરું થયું`,
              },
              {
                ...employeeUpdate,
                id: 'supervisor-note',
                role: 'SUPERVISOR',
                kind: 'SUPERVISOR_UPDATE',
                personName: 'Suresh',
                note: `${supervisorStart}\n${longToken}\nSupervisor final line.`,
              },
            ],
          },
          { ...task, title: 'Completed fixture', status: 'COMPLETED' },
        ],
      },
      jest.fn(),
    );

    const strings = drawText.mock.calls.map(([text]) => String(text));
    expect(addPage.mock.calls.length).toBeGreaterThan(3);
    expect(
      strings.filter((text) => text === 'Comments / Updates'),
    ).toHaveLength(addPage.mock.calls.length);
    expect(
      strings.filter(
        (text) => text === 'Employee update continued · Review 1 · Amit',
      ).length,
    ).toBeGreaterThan(1);
    expect(strings.filter((text) => /^z+$/.test(text)).join('')).toBe(
      longToken + longToken,
    );
    expect(strings.filter((text) => /^Employee line \d+$/.test(text))).toEqual(
      paragraphs.split('\n'),
    );
    expect(strings.join('')).toContain('काम पूरा हुआ');
    expect(strings.join('')).toContain('કામ પૂરું થયું');
    expect(strings).toContain('Description still ends here.');
    expect(strings).toContain('Supervisor final line.');
    expect(strings).toContain('COMPLETED TODAY');
    const pageOf = (part: string) => {
      const call = drawText.mock.invocationCallOrder[strings.indexOf(part)];
      expect(call).toBeDefined();
      return addPage.mock.invocationCallOrder.filter((page) => page < call)
        .length;
    };
    expect(pageOf('Supervisor update · Suresh')).toBe(pageOf(supervisorStart));
    expect(pdf.subarray(0, 8).toString()).toMatch(/^%PDF-/);
  });

  it('moves an initial role heading and its first note together when a prior task leaves one line', async () => {
    const drawText = jest.spyOn(PDFDocument.prototype, 'text');
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    const fill = Array.from(
      { length: 28 },
      (_, index) => `Filler line ${index}`,
    ).join('\n');
    await renderDailyTaskReportPdf(
      {
        ...report,
        tasks: [
          { ...task, title: 'First fixture', description: fill },
          {
            ...task,
            title: 'Second fixture',
            hierarchyUpdates: [employeeUpdate],
          },
        ],
      },
      jest.fn(),
    );

    const timeOf = (part: string) => {
      const call = drawText.mock.calls.findIndex(([text]) => text === part);
      expect(call).toBeGreaterThanOrEqual(0);
      return drawText.mock.invocationCallOrder[call];
    };
    const roleHeading = timeOf('Employee update · Amit');
    expect(addPage.mock.invocationCallOrder[1]).toBeGreaterThan(
      timeOf('Filler line 27'),
    );
    expect(roleHeading).toBeGreaterThan(addPage.mock.invocationCallOrder[1]);
    expect(
      timeOf('Counted and photographed the original parcels.'),
    ).toBeGreaterThan(roleHeading);
  });
});
