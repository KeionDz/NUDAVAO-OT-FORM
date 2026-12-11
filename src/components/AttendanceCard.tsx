import { useState, type ReactNode } from 'react';
import type { Profile } from '../lib/buildForm';
import { newId, type DayRecord, type Evaluated, type Settings } from '../lib/overtime';
import { parseBiometricItems } from '../lib/parseBiometric';
import { compareWithForm, readFilledForm, recordsFromForm } from '../lib/parseForm';
import { parsePastedSheet } from '../lib/parsePaste';
import { addDays, dayName, formatDuration, formatShortDate, isValidIso, weekday } from '../lib/time';
import { Icon, type IconName } from './Icon';

export interface Loaded {
  records: DayRecord[];
  period?: { from: string; to: string };
  /** A filled form brings its blanks back too. */
  profile?: Partial<Profile>;
  dateFiled?: string;
  source: string;
}

interface Props {
  onLoad: (loaded: Loaded) => void;
  hasDays: boolean;
  settings: Settings;
}

type Tab = 'biometric' | 'paste' | 'type' | 'form';

const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'biometric', label: 'Biometric PDF', icon: 'file' },
  { id: 'paste', label: 'Paste from Excel', icon: 'clipboard' },
  { id: 'type', label: 'Type it in', icon: 'pencil' },
  { id: 'form', label: 'Filled OT form', icon: 'refresh' },
];

type Message = { kind: 'ok' | 'warn' | 'err'; text: string } | null;

/**
 * The ways attendance arrives:
 *  - the biometric "Transaction" PDF the HR system exports,
 *  - rows copied out of the DTR spreadsheet,
 *  - nothing but a picture of the sheet — then the days are created here and
 *    the time-outs typed in,
 *  - a form this app already filled out, to correct it and fill it out again.
 * Each one replaces the list below; none of it is stored.
 */
export function AttendanceCard({ onLoad, hasDays, settings }: Props) {
  const [tab, setTab] = useState<Tab>('biometric');
  const [message, setMessage] = useState<Message>(null);

  return (
    <section className="card" aria-labelledby="att-title">
      <div className="card__head">
        <h2 className="card__title" id="att-title">
          <span className="card__step">2</span> Attendance
        </h2>
        <p className="card__sub">
          Read on this computer only — nothing is uploaded anywhere.
          {hasDays && ' Loading again replaces the days below.'}
        </p>
      </div>

      <div className="tabs" role="tablist" aria-label="How to load attendance">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className={`tab${tab === t.id ? ' tab--on' : ''}`}
            onClick={() => {
              setTab(t.id);
              setMessage(null);
            }}
          >
            <Icon name={t.icon} /> {t.label}
          </button>
        ))}
      </div>

      <div className="card__body stack" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'biometric' && <BiometricPanel onLoad={onLoad} setMessage={setMessage} />}
        {tab === 'paste' && <PastePanel onLoad={onLoad} setMessage={setMessage} />}
        {tab === 'type' && <TypePanel onLoad={onLoad} setMessage={setMessage} />}
        {tab === 'form' && <FormPanel onLoad={onLoad} setMessage={setMessage} settings={settings} />}

        {message && (
          <p className={`notice notice--${message.kind}`} role="status">
            <Icon name={message.kind === 'ok' ? 'check' : 'alert'} />
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}

interface PanelProps {
  onLoad: (loaded: Loaded) => void;
  setMessage: (m: Message) => void;
}

function BiometricPanel({ onLoad, setMessage }: PanelProps) {
  const [busy, setBusy] = useState(false);

  async function read(file: File) {
    if (file.type && file.type !== 'application/pdf') {
      setMessage({ kind: 'err', text: `“${file.name}” is not a PDF. Export the Transaction report as PDF.` });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { pdfTextItems } = await import('../lib/pdfText');
      const result = parseBiometricItems(await pdfTextItems(await file.arrayBuffer()));
      if (result.records.length === 0) {
        setMessage({
          kind: 'err',
          text: 'No swipes found. This reads the biometric “Transaction” report (Date, Time, Check In/Out columns).',
        });
        return;
      }
      const dates = result.records.map((r) => r.date);
      const period = result.period ?? { from: dates[0], to: dates[dates.length - 1] };
      onLoad({ records: result.records, period, source: file.name });
      setMessage({
        kind: 'ok',
        text: `Read ${result.punches.length} swipes over ${result.records.length} days, ${formatShortDate(period.from)} – ${formatShortDate(period.to)}.`,
      });
    } catch {
      setMessage({ kind: 'err', text: `Could not read “${file.name}”. Is it a PDF that opens normally?` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <PdfDrop
      title="Choose or drop the Transaction PDF"
      busy={busy}
      onFile={(file) => void read(file)}
      hint={
        <>
          The biometric export, e.g. <code>Transaction_2026-09-01_2026-09-30.pdf</code>. The last check-out of each day
          is used; lunch swipes are ignored.
        </>
      }
    />
  );
}

/** A PDF chosen or dropped; each panel reads it its own way. */
function PdfDrop({ title, hint, busy, onFile }: {
  title: string;
  hint: ReactNode;
  busy: boolean;
  onFile: (file: File) => void;
}) {
  const [over, setOver] = useState(false);

  return (
    <label
      className={`dropzone${over ? ' dropzone--over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files[0];
        if (file && !busy) onFile(file);
      }}
    >
      <span className="dropzone__icon">
        <Icon name={busy ? 'refresh' : 'upload'} size={24} />
      </span>
      <span className="dropzone__title">{busy ? 'Reading…' : title}</span>
      <span className="dropzone__hint">{hint}</span>
      <input
        type="file"
        accept="application/pdf,.pdf"
        className="visually-hidden"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = '';
        }}
      />
    </label>
  );
}

function PastePanel({ onLoad, setMessage }: PanelProps) {
  const [text, setText] = useState('');
  const [firstDate, setFirstDate] = useState('');

  function read() {
    const result = parsePastedSheet(text, isValidIso(firstDate) ? firstDate : null);
    if (result.undated > 0) {
      setMessage({
        kind: 'warn',
        text: `${result.undated} row${result.undated === 1 ? ' has' : 's have'} no date. Set “Date of the first row” so each row gets the next day.`,
      });
      return;
    }
    if (result.records.length === 0) {
      setMessage({ kind: 'err', text: 'No days found. Paste rows that have times like 17:55 or 5:30 PM.' });
      return;
    }
    const dates = result.records.map((r) => r.date);
    onLoad({
      records: result.records,
      period: { from: dates[0], to: dates[dates.length - 1] },
      source: 'pasted rows',
    });
    setMessage({
      kind: 'ok',
      text: `Read ${result.records.length} days, ${formatShortDate(dates[0])} – ${formatShortDate(dates[dates.length - 1])}.${
        result.skipped.length ? ` Skipped ${result.skipped.length} header line${result.skipped.length === 1 ? '' : 's'}.` : ''
      }`,
    });
  }

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="paste-text">Rows from your DTR sheet</label>
        <p className="field__hint" id="paste-hint">
          Select the rows in Excel and copy (Ctrl+C), then paste here. Columns: schedule in, schedule out, time in, time
          out — or just a date and the time out. REST DAY and HOLIDAY rows count as days.
        </p>
        <textarea
          id="paste-text"
          className="input textarea textarea--sheet"
          aria-describedby="paste-hint"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'REST DAY\n8:30 AM\t5:30 PM\t08:05\t17:55\n8:30 AM\t5:30 PM\t08:23\t18:57'}
        />
      </div>
      <div className="fields fields--2">
        <div className="field">
          <label className="field__label" htmlFor="paste-first">Date of the first row</label>
          <p className="field__hint">Only needed when the rows have no date column.</p>
          <input
            id="paste-first"
            type="date"
            className="input"
            value={firstDate}
            onChange={(e) => setFirstDate(e.target.value)}
          />
        </div>
        <div className="field" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn--primary" disabled={!text.trim()} onClick={read}>
            <Icon name="check" /> Read the rows
          </button>
        </div>
      </div>
    </>
  );
}

function TypePanel({ onLoad, setMessage }: PanelProps) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  function create() {
    if (!isValidIso(from) || !isValidIso(to) || to < from) {
      setMessage({ kind: 'err', text: 'Pick a start date and an end date on or after it.' });
      return;
    }
    const records: DayRecord[] = [];
    for (let d = from; d <= to && records.length < 62; d = addDays(d, 1)) {
      records.push({ id: newId(), date: d, dayType: weekday(d) === 0 ? 'restday' : 'ordinary' });
    }
    onLoad({ records, period: { from, to }, source: 'typed in' });
    setMessage({
      kind: 'ok',
      text: `Created ${records.length} days. Type each day's time out in the table below — Sundays start as rest days.`,
    });
  }

  return (
    <>
      <p className="muted">
        For when all you have is a picture of the sheet: create the days for the cutoff, then type each time out.
      </p>
      <div className="fields fields--3">
        <div className="field">
          <label className="field__label" htmlFor="type-from">From</label>
          <input id="type-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="type-to">To</label>
          <input id="type-to" type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="field" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn--primary" disabled={!from || !to} onClick={create}>
            <Icon name="calendar" /> Create the days
          </button>
        </div>
      </div>
    </>
  );
}

/** Why the rules leave a day off that the old form had on it. */
function whyLeftOff(day: Evaluated, settings: Settings): string {
  switch (day.status) {
    case 'saturday':
      return 'late Saturday';
    case 'worked-off':
      return 'rest day';
    case 'under':
      return `not over ${settings.thresholdMinutes === 60 ? '1 hr' : `${settings.thresholdMinutes} min`}`;
    default:
      return 'not overtime by the rules';
  }
}

/**
 * A form already filled out — signed, maybe already returned by HR — read
 * back so it can be corrected. Its days are judged by the rules again rather
 * than copied, so a day the old form should not have claimed (a late
 * Saturday) comes back unticked, and the message says what moved the total.
 *
 * Signatures are not carried over: the supervisor signed the old hours, not
 * the corrected ones.
 */
function FormPanel({ onLoad, setMessage, settings }: PanelProps & { settings: Settings }) {
  const [busy, setBusy] = useState(false);

  async function read(file: File) {
    if (file.type && file.type !== 'application/pdf') {
      setMessage({ kind: 'err', text: `“${file.name}” is not a PDF. Choose the form as this app downloaded it.` });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { pdfPages } = await import('../lib/pdfText');
      const pages = await pdfPages(await file.arrayBuffer());
      const form = readFilledForm(pages);
      if (form.rows.length === 0) {
        setMessage({
          kind: 'err',
          text: pages.flat().some((i) => i.str.trim())
            ? `No overtime rows found in “${file.name}”. This reads the Overtime Authorization Form as this app fills it out.`
            : `“${file.name}” has no text to read — it looks like a scan or a photo. Use the PDF this app downloaded.`,
        });
        return;
      }

      const records = recordsFromForm(form.rows, settings);
      const dates = records.map((r) => r.date).sort();
      const period = form.period ?? { from: dates[0], to: dates[dates.length - 1] };
      onLoad({ records, period, profile: form.profile, dateFiled: form.dateFiled, source: file.name });

      const { unticked, total, linesMatch } = compareWithForm(records, form, settings);
      const n = records.length;
      const text = [
        `Read ${n} day${n === 1 ? '' : 's'} from the form, ${formatShortDate(period.from)} – ${formatShortDate(period.to)}, with its details and date filed.`,
      ];
      if (form.skipped) {
        text.push(`${form.skipped} row${form.skipped === 1 ? '' : 's'} could not be read — add ${form.skipped === 1 ? 'it' : 'them'} by hand.`);
      }
      if (unticked.length) {
        const list = unticked
          .map((d) => `${dayName(d.record.date).slice(0, 3)}, ${formatShortDate(d.record.date)} (${whyLeftOff(d, settings)})`)
          .join(', ');
        const was = form.hours.total !== undefined ? ` instead of the form's ${formatDuration(form.hours.total)}` : '';
        const it = unticked.length === 1 ? 'it' : 'them';
        text.push(`The rules leave ${list} off, so the total is ${formatDuration(total)}${was}. Tick ${it} below to keep ${it}.`);
      }
      if (!linesMatch) {
        text.push('Some of the form’s hour lines don’t match its days — if any were holidays or rest days, set their type below.');
      }
      setMessage({ kind: unticked.length || form.skipped || !linesMatch ? 'warn' : 'ok', text: text.join(' ') });
    } catch {
      setMessage({ kind: 'err', text: `Could not read “${file.name}”. Is it a PDF that opens normally?` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <PdfDrop
      title="Choose or drop a filled OT form"
      busy={busy}
      onFile={(file) => void read(file)}
      hint={
        <>
          A form this app filled out, signed or not, e.g. <code>OT Form - Dela Cruz - November 2026.pdf</code>. Its days
          come back into the table to correct, and its details replace those in step 1. Signatures are not copied — add
          them again in step 1.
        </>
      }
    />
  );
}
