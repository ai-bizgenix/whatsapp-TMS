/// <reference lib="es2022.intl" />

import { join } from 'node:path';
import * as PDFDocument from 'pdfkit';
import { isDrivePhotoLink } from '../google-drive/google-drive-photo-link';
import type {
  DailyTaskHierarchyUpdate,
  DailyTaskReportData,
  DailyTaskReportTask,
} from './daily-task-report-data';

type Font =
  | 'Noto Sans'
  | 'Noto Sans Devanagari'
  | 'Noto Sans Gujarati'
  | 'Noto Sans Math';
type TextRun = { font: Font; text: string };
type ReviewStrip = { continuation: string; fill: string; edge: string };
type TableLine = {
  text: string;
  url?: string;
  boldFrom?: number;
  strip?: ReviewStrip;
  startsStrip?: boolean;
  endsStrip?: boolean;
  keepWithNext?: boolean;
  muted?: boolean;
};
type TextEmphasis = { color: string; width: number };
type PhotoUrl = (
  taskId: string,
  updateId: string,
  driveFallback?: string,
) => string;

const headers = [
  'S/No.',
  'Tasks',
  'Assigned to / Forwarded to',
  'Comments / Updates',
  'Others',
];
const margin = 24;
const cellPadding = 6;
const updateColumn = 3;
const stripInset = 7;
const lineHeight = 14;
const sectionHeight = 24;
const fontSize = 10;
const bodyColor = '#13263b';
const nameEmphasis = { color: bodyColor, width: 0.3 };
const sectionEmphasis = { color: '#1c344b', width: 0.65 };
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const reviewTime = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});
const reviewColors: Record<
  DailyTaskHierarchyUpdate['role'],
  Pick<ReviewStrip, 'fill' | 'edge'>
> = {
  EMPLOYEE: { fill: '#eef5ff', edge: '#2563a3' },
  SUPERVISOR: { fill: '#edf8ef', edge: '#217345' },
  ADMIN: { fill: '#fbeef1', edge: '#a23553' },
};
const reviewStages = new Map([
  ['WAITING', 'Waiting for review'],
  ['SUPERVISOR_REVIEW', 'Supervisor review'],
  ['ADMIN_REVIEW', 'Admin review'],
  ['EMPLOYEE_REWORK', 'Returned to employee'],
  ['SUPERVISOR_REWORK', 'Returned to supervisor'],
  ['SUPERSEDED', 'Newer update submitted'],
]);

function textRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const { segment } of segmenter.segment(text)) {
    let font: Font = 'Noto Sans';
    if (segment === '→') font = 'Noto Sans Math';
    else if (/\p{Script=Devanagari}/u.test(segment))
      font = 'Noto Sans Devanagari';
    else if (/\p{Script=Gujarati}/u.test(segment)) font = 'Noto Sans Gujarati';
    const previous = runs[runs.length - 1];
    if (previous?.font === font) previous.text += segment;
    else runs.push({ font, text: segment });
  }
  return runs;
}

function textWidth(doc: PDFKit.PDFDocument, text: string): number {
  return textRuns(text).reduce(
    (width, run) => width + doc.font(run.font).widthOfString(run.text),
    0,
  );
}

function writeText(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  y: number,
  emphasis?: TextEmphasis,
) {
  if (emphasis)
    doc.save().strokeColor(emphasis.color).lineWidth(emphasis.width);
  for (const run of textRuns(text)) {
    doc
      .font(run.font)
      .text(
        run.text,
        x,
        y,
        emphasis
          ? { lineBreak: false, fill: true, stroke: true }
          : { lineBreak: false },
      );
    x += doc.widthOfString(run.text);
  }
  if (emphasis) doc.restore();
}

function wrapText(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number,
): TableLine[] {
  const lines: TableLine[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    let space = '';
    for (const token of paragraph.match(/\s+|\S+/gu) ?? []) {
      if (/^\s+$/u.test(token)) {
        space = token.replace(/\t/g, '    ');
        continue;
      }
      if (line && textWidth(doc, line + space + token) > width) {
        lines.push({ text: line });
        line = '';
        space = '';
      }
      if (textWidth(doc, token) <= width) {
        line += line ? space + token : token;
      } else {
        for (const { segment } of segmenter.segment(token)) {
          if (line && textWidth(doc, line + segment) > width) {
            lines.push({ text: line });
            line = '';
          }
          line += segment;
        }
      }
      space = '';
    }
    lines.push({ text: line });
  }
  return lines;
}

function wrapAssignment(
  doc: PDFKit.PDFDocument,
  label: string,
  names: string,
  width: number,
): TableLine[] {
  return wrapText(doc, `${label} ${names}`, width).map((line, index) => ({
    ...line,
    boldFrom: index === 0 ? label.length + 1 : 0,
  }));
}

function reviewLines(
  doc: PDFKit.PDFDocument,
  update: DailyTaskHierarchyUpdate,
  width: number,
  cycle: number | undefined,
): TableLine[] {
  const heading = {
    PROGRESS: 'Employee update',
    COMPLETED: 'Employee update',
    SUPERVISOR_UPDATE: 'Supervisor update',
    SUPERVISOR_REJECTED: 'Supervisor rejection',
    ADMIN_REJECTED: 'Admin rejection',
  }[update.kind];
  const cycleLabel = cycle === undefined ? undefined : `Review ${cycle}`;
  const continuationTitle = [
    `${heading} continued`,
    cycleLabel,
    update.personName,
  ]
    .filter(Boolean)
    .join(' · ');
  const continuation =
    textWidth(doc, continuationTitle) <= width
      ? continuationTitle
      : `${wrapText(doc, continuationTitle, width - textWidth(doc, '…'))[0].text}…`;
  const strip = { continuation, ...reviewColors[update.role] };
  const date = new Date(update.occurredAt);
  const stage =
    update.role === 'EMPLOYEE' && update.stage
      ? reviewStages.get(update.stage)
      : undefined;
  const details = [
    cycleLabel,
    update.role !== 'EMPLOYEE' && update.employeeName
      ? `For ${update.employeeName}`
      : undefined,
    update.kind === 'PROGRESS'
      ? 'Working'
      : update.kind === 'COMPLETED'
        ? 'Done'
        : undefined,
    Number.isFinite(date.getTime())
      ? `${reviewTime.format(date)} IST`
      : undefined,
    stage ? `Stage ${stage}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const headingLines = wrapText(
    doc,
    `${heading} · ${update.personName}`,
    width,
  );
  const detailLines = details ? wrapText(doc, details, width) : [];
  const contentLines = update.note ? wrapText(doc, update.note, width) : [];
  const labelCount = headingLines.length + detailLines.length;
  const lines = [...headingLines, ...detailLines, ...contentLines];
  return lines.map((line, index) => ({
    ...line,
    strip,
    startsStrip: index === 0,
    endsStrip: index === lines.length - 1,
    keepWithNext: index < labelCount && index < lines.length - 1,
    boldFrom: index < headingLines.length ? 0 : undefined,
    muted: index >= headingLines.length && index < labelCount,
  }));
}

function taskUpdateCells(
  doc: PDFKit.PDFDocument,
  task: DailyTaskReportTask,
  width: number,
  photoUrl: PhotoUrl,
): [TableLine[], TableLine[]] {
  const hierarchy = task.hierarchyUpdates ?? [];
  const linkedUpdates = new Set<string>();
  const hierarchyPhotos = new Set(
    hierarchy.flatMap(({ photoUpdateId, photoWebViewLink }) =>
      photoUpdateId &&
      (photoWebViewLink === undefined || isDrivePhotoLink(photoWebViewLink))
        ? [photoUpdateId]
        : [],
    ),
  );
  const comments =
    hierarchy.length && task.updateText === 'No Update'
      ? []
      : wrapText(doc, task.updateText, width);
  const photos = task.updates.flatMap(({ photoUpdateId, photoWebViewLink }) => {
    if (photoUpdateId && hierarchyPhotos.has(photoUpdateId)) return [];
    const link = photoLine(photoUpdateId, photoWebViewLink, false);
    return link ? [link] : [];
  });
  const reviews = new Map<string, number>();
  if (hierarchy.length) {
    while (comments.length < photos.length) comments.push({ text: '' });
  }
  for (const update of hierarchy) {
    const { reviewItemId } = update;
    if (reviewItemId && !reviews.has(reviewItemId))
      reviews.set(reviewItemId, reviews.size + 1);
    const review = reviewItemId ? reviews.get(reviewItemId) : undefined;
    const photo = photoLine(
      update.photoUpdateId,
      update.photoWebViewLink,
      true,
    );
    if (photo) {
      while (photos.length < comments.length) photos.push({ text: '' });
      photos.push(photo);
    }
    comments.push(...reviewLines(doc, update, width - stripInset, review));
  }
  return [comments, photos];

  function photoLine(
    updateId: string | null,
    driveUrl: string | undefined,
    hierarchyPhoto: boolean,
  ): TableLine | undefined {
    if (
      !updateId ||
      linkedUpdates.has(updateId) ||
      (driveUrl !== undefined && !isDrivePhotoLink(driveUrl))
    )
      return;
    linkedUpdates.add(updateId);
    const url = hierarchyPhoto
      ? photoUrl(task.id, updateId, driveUrl)
      : (driveUrl ?? photoUrl(task.id, updateId));
    return { text: 'View photo', url };
  }
}

export async function renderDailyTaskReportPdf(
  report: DailyTaskReportData,
  photoUrl: PhotoUrl,
): Promise<Buffer> {
  const doc = new PDFDocument({
    autoFirstPage: false,
    size: 'A4',
    layout: 'landscape',
    margin,
    info: { Title: 'TMS Daily Task Report' },
  });
  const parts: Buffer[] = [];
  doc.registerFont('Noto Sans', join(__dirname, 'fonts/NotoSans-Regular.ttf'));
  doc.registerFont(
    'Noto Sans Devanagari',
    join(__dirname, 'fonts/NotoSansDevanagari-Regular.ttf'),
  );
  doc.registerFont(
    'Noto Sans Gujarati',
    join(__dirname, 'fonts/NotoSansGujarati-Regular.ttf'),
  );
  doc.registerFont(
    'Noto Sans Math',
    join(__dirname, 'fonts/NotoSansMath-Regular.ttf'),
  );

  const [year, month, day] = report.reportDate.split('-');
  const displayDate = `${day}-${month}-${year}`;
  const widths = [58, 182, 205, 261];
  const contentWidth = widths.reduce((total, width) => total + width, 0);
  let bottom = 0;
  let y = 0;
  let pageLineCapacity = 0;

  function drawSection(title: string) {
    doc
      .rect(margin, y, doc.page.width - margin * 2, sectionHeight)
      .fill('#e8eef5');
    doc.fontSize(11).fillColor(sectionEmphasis.color);
    writeText(doc, title, margin + cellPadding, y + 5, sectionEmphasis);
    y += sectionHeight;
  }

  function startPage(section: string) {
    doc.addPage();
    widths[4] = doc.page.width - margin * 2 - contentWidth;
    bottom = doc.page.height - margin;
    doc.fontSize(18).fillColor(bodyColor);
    writeText(doc, 'TMS Daily Task Report', margin, margin);
    doc.fontSize(11);
    writeText(
      doc,
      `${report.companyName}   |   Report code ${report.code}   |   Report date ${displayDate}`,
      margin,
      margin + 27,
    );
    y = margin + 53;
    doc.fontSize(fontSize);
    const headerCells = headers.map((header, column) =>
      wrapText(doc, header, widths[column] - cellPadding * 2),
    );
    drawCells(
      headerCells,
      0,
      Math.max(...headerCells.map((cell) => cell.length)),
      true,
    );
    drawSection(section);
    pageLineCapacity = availableLines();
  }

  function drawCells(
    cells: TableLine[][],
    offset: number,
    count: number,
    heading = false,
    continuation?: TableLine,
  ) {
    const continuedLines = continuation ? 1 : 0;
    const height = cellPadding * 2 + lineHeight * (count + continuedLines);
    let x = margin;
    for (const [column, cell] of cells.entries()) {
      const box = doc.rect(x, y, widths[column], height).lineWidth(0.5);
      if (heading) box.fillAndStroke('#29435d', '#73869c');
      else box.stroke('#b8c4d0');
      const lines = cell.slice(offset, offset + count);
      const continuedColumn = column === updateColumn;
      if (continuation && continuedColumn) lines.unshift(continuation);
      for (const [index, line] of lines.entries()) {
        const top =
          y +
          cellPadding +
          (index + (continuedColumn ? 0 : continuedLines)) * lineHeight;
        const left = x + cellPadding + (line.strip ? stripInset : 0);
        if (line.strip) {
          const topInset = line.startsStrip ? 1 : 0;
          const bottomInset = line.endsStrip ? 1 : 0;
          const stripWidth = widths[column] - cellPadding * 2;
          const stripHeight = lineHeight - topInset - bottomInset;
          doc
            .rect(x + cellPadding, top + topInset, stripWidth, stripHeight)
            .fill(line.strip.fill);
          doc
            .rect(x + cellPadding, top + topInset, 2, stripHeight)
            .fill(line.strip.edge);
        }
        doc.fillColor(
          line.url
            ? '#075aa3'
            : heading
              ? '#ffffff'
              : line.muted
                ? '#475569'
                : bodyColor,
        );
        if (line.boldFrom === undefined) writeText(doc, line.text, left, top);
        else {
          const label = line.text.slice(0, line.boldFrom);
          writeText(doc, label, left, top);
          writeText(
            doc,
            line.text.slice(line.boldFrom),
            left + textWidth(doc, label),
            top,
            nameEmphasis,
          );
        }
        if (line.url) {
          const width = textWidth(doc, line.text);
          doc
            .moveTo(left, top + lineHeight - 1)
            .lineTo(left + width, top + lineHeight - 1)
            .stroke('#075aa3');
          doc.link(left, top, width, lineHeight, line.url);
        }
      }
      x += widths[column];
    }
    y += height;
  }

  function availableLines() {
    return Math.floor((bottom - y - cellPadding * 2) / lineHeight);
  }

  const sections = [
    {
      title: 'IN PROGRESS',
      tasks: report.tasks.filter((task) => task.status !== 'COMPLETED'),
    },
    {
      title: 'COMPLETED TODAY',
      tasks: report.tasks.filter((task) => task.status === 'COMPLETED'),
    },
  ];
  let serial = 0;
  for (const section of sections) {
    if (!y || bottom - y < sectionHeight + lineHeight + cellPadding * 2)
      startPage(section.title);
    else drawSection(section.title);

    doc.fontSize(fontSize);
    if (section.tasks.length === 0) {
      doc.fillColor('#35495f');
      writeText(doc, 'No tasks', margin + cellPadding, y + cellPadding);
      y += lineHeight + cellPadding * 2;
    }
    for (const task of section.tasks) {
      const assignmentWidth = widths[2] - cellPadding * 2;
      const temporaryAssignments = task.temporaryAssignments ?? [];
      const assignees = task.assignmentChains.length
        ? task.assignmentChains.map((chain) => chain.join(' → '))
        : task.originalAssigneeNames.length || !temporaryAssignments.length
          ? [task.originalAssigneeNames.join(', ') || 'Unknown']
          : [];
      const [comments, photos] = taskUpdateCells(
        doc,
        task,
        widths[updateColumn] - cellPadding * 2,
        photoUrl,
      );
      const cells = [
        wrapText(doc, String(++serial), widths[0] - cellPadding * 2),
        wrapText(
          doc,
          [task.title, task.description].filter(Boolean).join('\n'),
          widths[1] - cellPadding * 2,
        ),
        [
          ...wrapAssignment(
            doc,
            'Assigned by',
            task.originalAssigner ?? 'Unknown',
            assignmentWidth,
          ),
          ...assignees.flatMap((names) =>
            wrapAssignment(doc, 'Assigned to', names, assignmentWidth),
          ),
          ...temporaryAssignments.flatMap((assignment) => {
            const details = [
              'Temporary',
              assignment.archived ? 'Archived' : null,
              assignment.status === 'COMPLETED' ? 'Completed' : 'In progress',
            ].filter(Boolean);
            return [
              ...wrapAssignment(
                doc,
                assignment.historical
                  ? 'Previously assigned to'
                  : 'Assigned to',
                `${assignment.name} (${details.join(' · ')})`,
                assignmentWidth,
              ),
              ...(assignment.supervisorName
                ? wrapAssignment(
                    doc,
                    'Supervisor',
                    assignment.supervisorName,
                    assignmentWidth,
                  )
                : []),
            ];
          }),
        ],
        comments,
        photos,
      ];
      const lineCount = Math.max(...cells.map((cell) => cell.length));
      let offset = 0;
      while (offset < lineCount) {
        const firstComment = comments[offset];
        const continuation =
          firstComment?.strip && !firstComment.startsStrip
            ? {
                text: firstComment.strip.continuation,
                strip: firstComment.strip,
                startsStrip: true,
                boldFrom: 0,
              }
            : undefined;
        const capacity = availableLines();
        const maxCount = Math.min(
          lineCount - offset,
          capacity - (continuation ? 1 : 0),
        );
        let count = maxCount;
        while (count > 0 && comments[offset + count - 1]?.keepWithNext) count--;
        // An unusually long label can span a page, but a normal label stays with its note.
        if (count === 0 && capacity === pageLineCapacity) count = maxCount;
        if (count < 1) {
          startPage(section.title);
          continue;
        }
        doc.fontSize(fontSize);
        drawCells(cells, offset, count, false, continuation);
        offset += count;
        if (offset < lineCount) startPage(section.title);
      }
    }
  }
  return new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (part: Buffer) => parts.push(part));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(parts)));
    doc.end();
  });
}
