/**
 * midicsv-style CSV (Core spec §4.7): the record format of John Walker's midicsv and csvmidi, one line per event,
 * `track, tick, Record_type, fields…`, read from and written to the lossless file model.
 *
 * Every event of the model survives a round trip except two things midicsv has no record for: the running-status
 * flag on channel events (written back as full status bytes) and chunks other than the header and tracks.
 * Strings are the text event's bytes as the MIDI file writer stores them (Latin-1, or UTF-8 for text beyond Latin-1)
 * written in ASCII only: `"` is doubled, `\` is doubled, and every other byte outside 32–126 is a three-digit octal
 * escape (`\351`), so the file means the same in any text encoding. Reading gives those bytes one per character,
 * as `readMidiFile` does.
 */
import type { Division, EventData, MidiFileModel, TEvent, Track } from './smf/types';
import { textBytes } from './smf/write';

/** A line that is not a midicsv record we can read, with its 1-based line number. */
export class MidiCsvError extends Error {
  constructor(readonly line: number, message: string) {
    super(`Line ${line} of the CSV: ${message}`);
    this.name = 'MidiCsvError';
  }
}

const TEXT_RECORDS = {
  text: 'Text_t',
  copyrightNotice: 'Copyright_t',
  trackName: 'Title_t',
  instrumentName: 'Instrument_name_t',
  lyrics: 'Lyric_t',
  marker: 'Marker_t',
  cuePoint: 'Cue_point_t',
} as const;
const TEXT_TYPES = Object.fromEntries(Object.entries(TEXT_RECORDS).map(([k, v]) => [v, k])) as Record<string, keyof typeof TEXT_RECORDS>;
const SMPTE_BITS: Record<number, number> = { 24: 0, 25: 1, 29: 2, 30: 3 };
const SMPTE_RATES = [24, 25, 29, 30] as const;

/** The text event's bytes, as the MIDI file writer stores them, in quotes with every non-ASCII byte escaped. */
function quote(text: string): string {
  let s = '"';
  for (const c of textBytes(text)) {
    if (c === 0x22) s += '""';
    else if (c === 0x5c) s += '\\\\';
    else if (c >= 32 && c <= 126) s += String.fromCharCode(c);
    else s += '\\' + c.toString(8).padStart(3, '0');
  }
  return s + '"';
}

const bytes = (data: ArrayLike<number>) => [data.length, ...Array.from(data)].join(', ');

function divisionValue(d: Division): number {
  return 'ppq' in d ? d.ppq & 0x7fff : ((256 - d.fps) << 8) | (d.ticksPerFrame & 0xff);
}

function record(ev: EventData): string | null {
  switch (ev.type) {
    case 'noteOn': return `Note_on_c, ${ev.channel}, ${ev.noteNumber}, ${ev.velocity}`;
    // A note-off written as note-on with velocity 0 stays one, as midicsv shows it.
    case 'noteOff': return ev.byte9 ? `Note_on_c, ${ev.channel}, ${ev.noteNumber}, 0` : `Note_off_c, ${ev.channel}, ${ev.noteNumber}, ${ev.velocity}`;
    case 'noteAftertouch': return `Poly_aftertouch_c, ${ev.channel}, ${ev.noteNumber}, ${ev.amount}`;
    case 'controller': return `Control_c, ${ev.channel}, ${ev.controllerType}, ${ev.value}`;
    case 'programChange': return `Program_c, ${ev.channel}, ${ev.programNumber}`;
    case 'channelAftertouch': return `Channel_aftertouch_c, ${ev.channel}, ${ev.amount}`;
    case 'pitchBend': return `Pitch_bend_c, ${ev.channel}, ${ev.value + 0x2000}`;
    case 'sequenceNumber': return `Sequence_number, ${ev.number}`;
    case 'channelPrefix': return `Channel_prefix, ${ev.channel}`;
    case 'portPrefix': return `MIDI_port, ${ev.port}`;
    case 'setTempo': return `Tempo, ${Math.round(ev.microsecondsPerBeat)}`;
    // As in midicsv, the raw bytes: the hour byte carries the frame rate in its top bits.
    case 'smpteOffset': return `SMPTE_offset, ${((SMPTE_BITS[ev.frameRate] ?? 0) << 5) | (ev.hour & 0x1f)}, ${ev.min}, ${ev.sec}, ${ev.frame}, ${ev.subFrame}`;
    case 'timeSignature': return `Time_signature, ${ev.numerator}, ${Math.round(Math.log2(ev.denominator))}, ${ev.metronome}, ${ev.thirtyseconds}`;
    case 'keySignature': return `Key_signature, ${ev.key}, ${ev.scale === 1 ? '"minor"' : '"major"'}`;
    case 'sequencerSpecific': return `Sequencer_specific, ${bytes(ev.data)}`;
    case 'unknownMeta': return `Unknown_meta_event, ${ev.metatypeByte}, ${bytes(ev.data)}`;
    case 'sysEx': return `System_exclusive, ${bytes(ev.data)}`;
    case 'endSysEx': return `System_exclusive_packet, ${bytes(ev.data)}`;
    case 'endOfTrack': return null;
    default: return `${TEXT_RECORDS[ev.type]}, ${quote(ev.text)}`;
  }
}

/** The file as midicsv text, one record per line, ending with a newline. */
export function writeMidiCsv(file: MidiFileModel): string {
  const lines = [`0, 0, Header, ${file.format}, ${file.tracks.length}, ${divisionValue(file.division)}`];
  file.tracks.forEach((track, i) => {
    const n = i + 1;
    lines.push(`${n}, 0, Start_track`);
    for (const { tick, ev } of track.events) {
      const r = record(ev);
      if (r) lines.push(`${n}, ${tick}, ${r}`);
    }
    lines.push(`${n}, ${track.end}, End_track`);
  });
  lines.push('0, 0, End_of_file');
  return lines.join('\n') + '\n';
}

/** Splits one line into fields: commas separate, a quoted field may hold commas, `""`, `\\` and `\ooo`. */
function fields(line: string, at: number): (string | { text: string })[] {
  const out: (string | { text: string })[] = [];
  let i = 0;
  while (i <= line.length) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    if (line[i] === '"') {
      let text = '';
      i++;
      for (;;) {
        if (i >= line.length) throw new MidiCsvError(at, 'a string has no closing quote.');
        const ch = line[i];
        if (ch === '"') {
          if (line[i + 1] === '"') {
            text += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (ch === '\\') {
          const oct = /^[0-7]{3}/.exec(line.slice(i + 1, i + 4));
          if (oct) {
            text += String.fromCharCode(parseInt(oct[0], 8) & 0xff);
            i += 4;
          } else {
            text += line[i + 1] ?? '';
            i += 2;
          }
          continue;
        }
        if (ch.charCodeAt(0) > 0xff) throw new MidiCsvError(at, `the character "${ch}" is not a single byte; write it as \\ooo.`);
        text += ch;
        i++;
      }
      out.push({ text });
      while (line[i] === ' ' || line[i] === '\t') i++;
    } else {
      const end = line.indexOf(',', i);
      out.push(line.slice(i, end < 0 ? line.length : end).trim());
      i = end < 0 ? line.length : end;
    }
    if (i >= line.length) break;
    if (line[i] !== ',') throw new MidiCsvError(at, 'expected a comma after a string.');
    i++;
  }
  return out;
}

/** Reads midicsv text into the file model. Lines starting with `#` or `;` and blank lines are skipped. */
export function readMidiCsv(text: string): MidiFileModel {
  let header: { format: 0 | 1 | 2; count: number; division: Division } | null = null;
  const tracks: Track[] = [];
  let open: { n: number; track: Track } | null = null;
  let ended = false;
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const at = idx + 1;
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) return;
    if (ended) throw new MidiCsvError(at, 'a record after End_of_file.');
    const f = fields(line, at);
    const num = (k: number, lo: number, hi: number, what: string): number => {
      const v = f[k];
      if (typeof v !== 'string' || !/^-?\d+$/.test(v)) throw new MidiCsvError(at, `${what} must be a whole number.`);
      const n = Number(v);
      if (n < lo || n > hi) throw new MidiCsvError(at, `${what} ${n} is outside ${lo}–${hi}.`);
      return n;
    };
    const str = (k: number, what: string): string => {
      const v = f[k];
      if (typeof v !== 'object') throw new MidiCsvError(at, `${what} must be a quoted string.`);
      return v.text;
    };
    const data = (k: number): number[] => {
      const len = num(k, 0, 0x0fffffff, 'The length');
      if (f.length !== k + 1 + len) throw new MidiCsvError(at, `the length says ${len} bytes but ${f.length - k - 1} follow.`);
      return Array.from({ length: len }, (_, j) => num(k + 1 + j, 0, 255, 'A data byte'));
    };
    const arity = (n: number) => {
      if (f.length !== n) throw new MidiCsvError(at, `${String(f[2])} takes ${n - 3} fields after the type, not ${f.length - 3}.`);
    };

    const track = num(0, 0, 0xffff, 'The track');
    const tick = num(1, 0, 0x0fffffff * 1024, 'The time');
    const type = f[2];
    if (typeof type !== 'string' || !type) throw new MidiCsvError(at, 'the record type is missing.');

    if (type === 'Header') {
      if (header) throw new MidiCsvError(at, 'a second Header.');
      arity(6);
      const div = num(5, 1, 0xffff, 'The division');
      header = {
        format: num(3, 0, 2, 'The format') as 0 | 1 | 2,
        count: num(4, 0, 0xffff, 'The track count'),
        division: div & 0x8000 ? { fps: 256 - (div >> 8), ticksPerFrame: div & 0xff } : { ppq: div },
      };
      return;
    }
    if (!header) throw new MidiCsvError(at, 'the file must start with a Header record.');
    if (type === 'End_of_file') {
      if (open) throw new MidiCsvError(at, `track ${open.n} has no End_track.`);
      ended = true;
      return;
    }
    if (type === 'Start_track') {
      if (open) throw new MidiCsvError(at, `track ${open.n} has no End_track.`);
      if (track !== tracks.length + 1) throw new MidiCsvError(at, `expected track ${tracks.length + 1} to start, not ${track}.`);
      open = { n: track, track: { events: [], end: 0 } };
      return;
    }
    if (!open || track !== open.n) throw new MidiCsvError(at, `track ${track} is not open (Start_track first).`);
    const events: TEvent[] = open.track.events;
    if (events.length && tick < events[events.length - 1]!.tick) throw new MidiCsvError(at, 'times within a track must not go back.');
    if (type === 'End_track') {
      arity(3);
      open.track.end = tick;
      tracks.push(open.track);
      open = null;
      return;
    }

    const ch = () => num(3, 0, 15, 'The channel');
    let ev: EventData;
    switch (type) {
      case 'Note_on_c': {
        arity(6);
        const velocity = num(5, 0, 127, 'The velocity');
        ev = velocity === 0
          ? { type: 'noteOff', channel: ch(), noteNumber: num(4, 0, 127, 'The note'), velocity: 0, byte9: true }
          : { type: 'noteOn', channel: ch(), noteNumber: num(4, 0, 127, 'The note'), velocity };
        break;
      }
      case 'Note_off_c': arity(6); ev = { type: 'noteOff', channel: ch(), noteNumber: num(4, 0, 127, 'The note'), velocity: num(5, 0, 127, 'The velocity') }; break;
      case 'Poly_aftertouch_c': arity(6); ev = { type: 'noteAftertouch', channel: ch(), noteNumber: num(4, 0, 127, 'The note'), amount: num(5, 0, 127, 'The pressure') }; break;
      case 'Control_c': arity(6); ev = { type: 'controller', channel: ch(), controllerType: num(4, 0, 127, 'The controller'), value: num(5, 0, 127, 'The value') }; break;
      case 'Program_c': arity(5); ev = { type: 'programChange', channel: ch(), programNumber: num(4, 0, 127, 'The program') }; break;
      case 'Channel_aftertouch_c': arity(5); ev = { type: 'channelAftertouch', channel: ch(), amount: num(4, 0, 127, 'The pressure') }; break;
      case 'Pitch_bend_c': arity(5); ev = { type: 'pitchBend', channel: ch(), value: num(4, 0, 16383, 'The bend') - 0x2000 }; break;
      case 'Sequence_number': arity(4); ev = { meta: true, type: 'sequenceNumber', number: num(3, 0, 0xffff, 'The number') }; break;
      case 'Channel_prefix': arity(4); ev = { meta: true, type: 'channelPrefix', channel: num(3, 0, 255, 'The channel') }; break;
      case 'MIDI_port': arity(4); ev = { meta: true, type: 'portPrefix', port: num(3, 0, 255, 'The port') }; break;
      case 'Tempo': arity(4); ev = { meta: true, type: 'setTempo', microsecondsPerBeat: num(3, 1, 0xffffff, 'The tempo') }; break;
      case 'SMPTE_offset': {
        arity(8);
        const hb = num(3, 0, 255, 'The hour');
        ev = { meta: true, type: 'smpteOffset', frameRate: SMPTE_RATES[(hb >> 5) & 3]!, hour: hb & 0x1f, min: num(4, 0, 255, 'The minute'), sec: num(5, 0, 255, 'The second'), frame: num(6, 0, 255, 'The frame'), subFrame: num(7, 0, 255, 'The fraction') };
        break;
      }
      case 'Time_signature': arity(7); ev = { meta: true, type: 'timeSignature', numerator: num(3, 0, 255, 'The numerator'), denominator: 2 ** num(4, 0, 30, 'The denominator power'), metronome: num(5, 0, 255, 'The click'), thirtyseconds: num(6, 0, 255, 'The 32nds per quarter') }; break;
      case 'Key_signature': {
        arity(5);
        const mode = str(4, 'The mode').toLowerCase();
        if (mode !== 'major' && mode !== 'minor') throw new MidiCsvError(at, 'the mode must be "major" or "minor".');
        ev = { meta: true, type: 'keySignature', key: num(3, -128, 127, 'The key'), scale: mode === 'minor' ? 1 : 0 };
        break;
      }
      case 'Sequencer_specific': ev = { meta: true, type: 'sequencerSpecific', data: data(3) }; break;
      case 'Unknown_meta_event': ev = { meta: true, type: 'unknownMeta', metatypeByte: num(3, 0, 127, 'The meta type'), data: data(4) }; break;
      case 'System_exclusive': ev = { type: 'sysEx', data: data(3) }; break;
      case 'System_exclusive_packet': ev = { type: 'endSysEx', data: data(3) }; break;
      default: {
        const kind = TEXT_TYPES[type];
        if (!kind) throw new MidiCsvError(at, `unknown record type "${type}".`);
        arity(4);
        ev = { meta: true, type: kind, text: str(3, 'The text') } as EventData;
      }
    }
    events.push({ tick, ev });
  });

  if (!header) throw new MidiCsvError(lines.length, 'there is no Header record.');
  if (open) throw new MidiCsvError(lines.length, `track ${(open as { n: number }).n} has no End_track.`);
  if (!ended) throw new MidiCsvError(lines.length, 'the file has no End_of_file record.');
  const h = header as { format: 0 | 1 | 2; count: number; division: Division };
  if (h.count !== tracks.length) throw new MidiCsvError(lines.length, `the Header says ${h.count} tracks but ${tracks.length} are present.`);
  return { format: h.format, division: h.division, tracks, chunks: [] };
}
