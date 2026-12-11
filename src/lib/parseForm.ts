import type { Period, Profile } from './buildForm';
import {
  COLUMNS, HEADER, HOURS, ROWS_PER_PAGE, SIGNATORIES, rowBaseline, type Slot,
} from './formLayout';
import {
  defaultShiftEnd, evaluateAll, newId, totalsOf, type DayRecord, type Evaluated, type Settings, type Totals,
} from './overtime';
import { parseDate, parseDuration, parseTime, weekday } from './time';

/**
 * Reads a filled Overtime Authorization Form back — one this app made — so a
 * form already filed can be corrected and filled out again.
 *
 * fillForm.ts draws every value into its measured blank, so this looks in the
 * same blanks (formLayout.ts) for whatever text is not the form's own. The
 * printed labels never sit inside a blank and the underscores are easy to
 * tell apart, so what is left is the values. Reading by position, not by
 * font or size, also reads forms filled at other sizes (the September one
 * was) and ones a signing tool has saved over.
 *
 * Takes positioned strings so it runs the same in the browser and in the
 * checks. A scan or a form filled in by hand has no text: no rows come back.
 */

/** A piece of text and where it sits, top-down, the way formLayout.ts measures. */
export interface PlacedText {
  str: string;
  x: number;
  /** Baseline, from the top of the page. */
  y: number;
  width: number;
}

/** pdf.js places text bottom-up; `pageTop` is the top edge of the page (its view box). */
export function placeText(item: { str: string; transform: number[]; width: number }, pageTop: number): PlacedText {
  return { str: item.str, x: item.transform[4], y: pageTop - item.transform[5], width: item.width };
}

export interface FormRowRead {
  date: string;
  start: number;
  end: number;
}

export interface FilledForm {
  /** Only the blanks that had something in them. */
  profile: Partial<Profile>;
  period?: Period;
  dateFiled?: string;
  rows: FormRowRead[];
  /** Rows with text that is not a date and a time span. */
  skipped: number;
  /** The hour lines as printed, in minutes. */
  hours: Partial<Record<keyof typeof HOURS, number>>;
}

/** How far a value's baseline may sit from its blank's. Rows are 14 pt apart. */
const NEAR = 3;

/** The form's own underscores, which run through every blank. */
function isFormsOwn(s: string): boolean {
  return !s.trim() || s.includes('__');
}

/** The text in one blank, pieces joined left to right. */
function textIn(items: PlacedText[], slot: Slot): string {
  const parts = items
    .filter((i) => {
      const mid = i.x + i.width / 2;
      return !isFormsOwn(i.str) && Math.abs(i.y - slot.y) <= NEAR && mid >= slot.x0 && mid <= slot.x1;
    })
    .sort((a, b) => a.x - b.x);
  let text = '';
  let end = -Infinity;
  for (const p of parts) {
    // A gap means a space; pieces that touch are one word split by the PDF.
    text += (text && p.x - end > 1 ? ' ' : '') + p.str;
    end = p.x + p.width;
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** "5:30 PM - 6:49 PM" → [1050, 1129]. */
function timeSpan(text: string): [number, number] | null {
  const [a, b, ...rest] = text.split(/\s*[-–]\s*/);
  if (rest.length || a === undefined || b === undefined) return null;
  const start = parseTime(a);
  const end = parseTime(b);
  return start === null || end === null ? null : [start, end];
}

export function readFilledForm(pages: PlacedText[][]): FilledForm {
  const first = pages[0] ?? [];
  const text = (slot: Slot) => textIn(first, slot);

  // The form prints "20" and the filler wrote the last two digits.
  const yy = text(HEADER.periodYear).match(/^\d{2}$/);
  const filed = parseDate(text(HEADER.dateFiled), 0) ?? parseDate(text(SIGNATORIES.preparedDate), 0) ?? undefined;
  const year = yy ? 2000 + Number(yy[0]) : filed ? Number(filed.slice(0, 4)) : 0;

  const rows: FormRowRead[] = [];
  let skipped = 0;
  for (const items of pages) {
    for (let i = 0; i < ROWS_PER_PAGE; i++) {
      const y = rowBaseline(i);
      const dateText = textIn(items, { ...COLUMNS.date, y });
      const timeText = textIn(items, { ...COLUMNS.time, y });
      if (!dateText && !timeText) continue;
      const date = parseDate(dateText, year);
      const span = timeSpan(timeText);
      if (date && span) rows.push({ date, start: span[0], end: span[1] });
      else skipped += 1;
    }
  }

  let from = parseDate(text(HEADER.periodFrom), year);
  const to = parseDate(text(HEADER.periodTo), year);
  // "Dec. 16 to Jan. 5, 2027": the year printed is the end's.
  if (from && to && from > to) from = `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`;

  const hours: FilledForm['hours'] = {};
  for (const key of Object.keys(HOURS) as Array<keyof typeof HOURS>) {
    const minutes = parseDuration(text(HOURS[key]));
    if (minutes !== null) hours[key] = minutes;
  }

  const found: Partial<Profile> = {
    name: text(HEADER.name) || text(SIGNATORIES.requestor),
    position: text(HEADER.position),
    department: text(HEADER.department),
    reason: [text(HEADER.reason1), text(HEADER.reason2)].filter(Boolean).join(' '),
    superior: text(SIGNATORIES.superior),
    hrLead: text(SIGNATORIES.hrLead),
  };
  const profile = Object.fromEntries(Object.entries(found).filter(([, v]) => v)) as Partial<Profile>;

  return {
    profile,
    period: from && to ? { from, to } : undefined,
    dateFiled: filed,
    rows,
    skipped,
    hours,
  };
}

/**
 * Turns the form's rows back into attendance, so the rules judge them again
 * rather than the form being taken at its word:
 *  - a span that starts at that day's shift end is overtime after the shift:
 *    its end is the time out, and a late Saturday or a short day is decided
 *    again — a Saturday ticked on the old form comes back unticked;
 *  - a Sunday span is time worked on a rest day, shown but never ticked on
 *    its own (as for attendance);
 *  - anything else — before a shift, a holiday, a shift end the DTR sheet
 *    set — is kept as the window the form printed.
 */
export function recordsFromForm(rows: FormRowRead[], settings: Settings): DayRecord[] {
  return rows.map(({ date, start, end }): DayRecord => {
    if (weekday(date) === 0) return { id: newId(), date, dayType: 'restday', timeIn: start, timeOut: end };
    if (start === defaultShiftEnd(date, settings)) return { id: newId(), date, dayType: 'ordinary', timeOut: end };
    return { id: newId(), date, dayType: 'ordinary', manual: { start, end } };
  });
}

const LINE_TOTAL: Record<keyof typeof HOURS, keyof Totals> = {
  ordinary: 'ordinary', ndOrdinary: 'ndOrdinary', sunday: 'sunday', excessSunday: 'excessSunday',
  legal: 'legal', ndLegal: 'ndLegal', special: 'special', ndSpecial: 'ndSpecial',
  others: 'ndSunday', total: 'total',
};

export interface Comparison {
  /** Days the form claimed that the rules now leave off. */
  unticked: Evaluated[];
  /** The total by the rules, as the table will show it. */
  total: number;
  /**
   * Whether ticking every day back reproduces the form's hour lines. False
   * when the form had hours on a holiday or rest-day line that the rows alone
   * cannot place — the day types then need setting by hand.
   */
  linesMatch: boolean;
}

export function compareWithForm(records: DayRecord[], form: FilledForm, settings: Settings): Comparison {
  const days = evaluateAll(records, settings);
  const asFiled = totalsOf(evaluateAll(records.map((r) => ({ ...r, include: true })), settings));
  return {
    unticked: days.filter((d) => !d.included),
    total: totalsOf(days).total,
    linesMatch: (Object.keys(HOURS) as Array<keyof typeof HOURS>).every(
      (key) => (form.hours[key] ?? 0) === asFiled[LINE_TOTAL[key]],
    ),
  };
}
