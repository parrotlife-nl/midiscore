/** MIDI Guide CSV (Profiles proposal §2) to and from profile rows, unchanged in content so the round trip is exact. */
import type { MidiGuideControl, MidiGuideTrigger } from './types';

export const MIDI_GUIDE_CONTROL_COLUMNS = [
  'manufacturer', 'device', 'section', 'parameter_name', 'parameter_description', 'cc_msb', 'cc_lsb', 'cc_min_value',
  'cc_max_value', 'cc_default_value', 'nrpn_msb', 'nrpn_lsb', 'nrpn_min_value', 'nrpn_max_value', 'nrpn_default_value',
  'orientation', 'notes', 'usage',
] as const;

export const MIDI_GUIDE_TRIGGER_COLUMNS = [
  'manufacturer', 'device', 'section', 'sound_name', 'sound_description', 'midi_channel', 'note_number_min_value',
  'note_number_max_value', 'note_number_default_value', 'comments', 'velocity_usage',
] as const;

const NUMERIC = new Set<string>([
  'cc_msb', 'cc_lsb', 'cc_min_value', 'cc_max_value', 'cc_default_value', 'nrpn_msb', 'nrpn_lsb', 'nrpn_min_value',
  'nrpn_max_value', 'nrpn_default_value', 'midi_channel', 'note_number_min_value', 'note_number_max_value', 'note_number_default_value',
]);

/** RFC 4180 records: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsvRecords(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export interface MidiGuideFile<T> {
  manufacturer: string;
  device: string;
  rows: T[];
}

function parseRows<T>(text: string, columns: readonly string[], kind: string): MidiGuideFile<T> {
  const [header, ...records] = parseCsvRecords(text).filter((r) => r.some((f) => f !== ''));
  if (!header || header.join(',') !== columns.join(',')) throw new Error(`Not a MIDI Guide ${kind} CSV: the header must be ${columns.join(',')}`);
  let manufacturer = '';
  let device = '';
  const rows = records.map((rec, n) => {
    const out: Record<string, string | number> = {};
    columns.forEach((col, i) => {
      const v = (rec[i] ?? '').trim();
      if (col === 'manufacturer') manufacturer ||= v;
      else if (col === 'device') device ||= v;
      else if (v === '') return;
      else if (NUMERIC.has(col)) {
        const num = Number(v);
        if (!Number.isInteger(num)) throw new Error(`MIDI Guide ${kind} CSV row ${n + 2}: ${col} is not a whole number (${v})`);
        out[col] = num;
      } else out[col] = v;
    });
    return out as T;
  });
  return { manufacturer, device, rows };
}

function writeRows(file: MidiGuideFile<object>, columns: readonly string[]): string {
  const lines = [columns.join(',')];
  for (const row of file.rows) {
    const r = row as Record<string, string | number | undefined>;
    lines.push(columns.map((c) => quote(String(c === 'manufacturer' ? file.manufacturer : c === 'device' ? file.device : r[c] ?? ''))).join(','));
  }
  return lines.join('\n') + '\n';
}

export const parseMidiGuideControls = (text: string) => parseRows<MidiGuideControl>(text, MIDI_GUIDE_CONTROL_COLUMNS, 'CC');
export const parseMidiGuideTriggers = (text: string) => parseRows<MidiGuideTrigger>(text, MIDI_GUIDE_TRIGGER_COLUMNS, 'triggers');
/** MIDI Guide CSV for an upstream pull request (Profiles proposal §7, Contribute). */
export const writeMidiGuideControls = (file: MidiGuideFile<MidiGuideControl>) => writeRows(file, MIDI_GUIDE_CONTROL_COLUMNS);
export const writeMidiGuideTriggers = (file: MidiGuideFile<MidiGuideTrigger>) => writeRows(file, MIDI_GUIDE_TRIGGER_COLUMNS);
