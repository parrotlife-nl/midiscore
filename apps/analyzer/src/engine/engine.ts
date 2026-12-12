/**
 * The streaming analysis engine (proposal §6). Raw messages are kept as they arrive; everything that depends on
 * the beat grid lives in a `Derived` state built incrementally note by note and beat by beat. When the grid
 * changes under earlier notes (the tempo estimate improves, another clock port is chosen, an option changes),
 * the derived state is rebuilt from the raw notes, so live input and a file give the same results.
 */
import { FLAM_WINDOW_MS, PULSES_PER_QUARTER, RETRIGGER_FILTER_MS, recogniseChords, STEPS, type SoundingNote } from '@miditools/core';
import { clockFigures, NO_CLOCK, type ClockFigures } from './clock';
import { DRUM_CHANNEL, drumName, relatedDrums } from './drums';
import { ClockTrack, clockMap, lastAtOrBefore, linearMap, meterMap, type MeterMap, type TimeMap } from './grid';
import { barQuarters, beatStarts, detectMeter, FOUR_FOUR, meterKey, quartersPerBeat, type MeterOnset } from './meter';
import { detectMode, type ModeCandidate } from './mode';
import { loopLength, similarity } from './repeats';
import { estimateTempo, type Onset } from './tempo';
import { chordSymbol, keyGuess, keySig, numeral, type Key } from './theory';
import { voiceTiming, type TimedOnset } from './timing';
import {
  DEFAULT_OPTIONS,
  type BarFigures,
  type BarVoice,
  type ChannelStats,
  type ChordEvent,
  type EngineInput,
  type EngineOptions,
  type GrooveVoice,
  type Meter,
  type Snapshot,
  type VoiceTiming,
  type WindowSize,
} from './types';

export const GHOST_VELOCITY_LT = 40;
export const ACCENT_VELOCITY_GTE = 100;
/** Without a grid a window bar is 2 s (4 bars ≈ 8 s, 16 bars ≈ 32 s at 120 BPM). */
const FREE_BAR_MS = 2000;
const TICKS = 960;
/** Beats: positions this close count as equal (floating-point rounding of clock fits). */
const EPS = 1e-3;
/** Similarity map and loop search look at most this many recent bars (a 60-minute map would be millions of cells). */
const REPEAT_BARS = 32;
const RECENT_CHORDS = 256;
/** Clock figures over 'all' stop at this many pulses (about 17 minutes at 120 BPM) to keep the fit cheap. */
const CLOCK_ALL_PULSES = 50000;
const VELOCITY_BINS = 8;
/** Bars of per-bar velocity kept per voice (the Velocity card's "over time" view). */
const VELOCITY_BARS = 64;
/** Notes below this (MIDI 48, an octave under middle C) are in bass range: where a bass line mostly plays. */
const BASS_BELOW = 48;
const ESTIMATE_EVERY_MS = 1000;
const ESTIMATE_ONSETS = 800;
/** Meter detection looks at the last 64 quarter notes (16 bars of 4/4), once per quarter note. */
const METER_WINDOW = 64;
/** A new meter must win every evaluation over this many of its bars before the readout (and the grid) changes. */
const METER_WIN_BARS = 2;

interface Voice {
  id: string;
  port: string;
  channel: number;
  name: string;
  drums: boolean;
}

interface Note {
  v: number;
  pitch: number;
  vel: number;
  on: number;
  off: number | null;
}

interface Hit {
  note: Note;
  pos: number;
  beatMs: number;
  grace: boolean;
}

interface VoiceBar {
  count: number;
  velSum: number;
  velSq: number;
  velHist: number[];
  low: number;
  high: number;
  poly: number;
  /** Notes below BASS_BELOW. */
  lowNotes: number;
}

interface Bar {
  hist: Float64Array;
  count: Float64Array;
  bass: Float64Array;
  roots: Float64Array;
  /** Chord roots and bass notes at phrase starts. */
  phrase: Float64Array;
  phraseBass: Float64Array;
  voiceHist: Map<number, Float64Array>;
  voices: Map<number, VoiceBar>;
  hits: Hit[];
  pattern: Set<number>;
  /** Chord id per beat ('' = none). */
  chords: string[];
  /** Per drum voice+note: [velSum, offSum, hits] per 16th step. */
  groove: Map<number, Float64Array>;
  flams: { v: number; note: number; spacing: number }[];
}

interface ChordChange {
  beat: number;
  t: number;
  rootPc: number;
  kind: string;
  bassPc: number | null;
  confidence: number;
}

const WINDOW_BARS: Record<WindowSize, number> = { '4': 4, '16': 16, all: Infinity };
const pcOfSpelling = (step: string, alter: number) => ([0, 2, 4, 5, 7, 9, 11][STEPS.indexOf(step)] + alter + 12) % 12;
const sameKey = (a: Key | null, b: Key | null) => !!a && !!b && a.tonicPc === b.tonicPc && a.mode === b.mode;

/** Everything that depends on the grid; rebuilt from the raw notes when the grid changes. */
let serials = 0;

class Derived {
  readonly serial = serials++;
  cursor = 0;
  bars: Bar[] = [];
  firstBar = -1;
  onPos: number[] = [];
  open = new Set<number>();
  harmony: number[] = [];
  active = new Map<number, number[]>();
  lastHit = new Map<number, number>();
  nextBeat = -1;
  chords: ChordChange[] = [];
  lastChord = '';
  cumHist = new Float64Array(12);
  cumBass = new Float64Array(12);
  cumRoots = new Float64Array(12);
  phraseBar = new Set<number>();
  cumPhrase = new Float64Array(12);
  cumPhraseBass = new Float64Array(12);
  key: Key | null = null;
  keyConf = 0;
  /** The key readout as it stood at the end of each bar (index = bar), for the per-bar export. */
  keys: { key: Key; conf: number; majorMinor: 'major' | 'minor' }[] = [];
  keyMajorMinor: 'major' | 'minor' = 'major';
  pending: Key | null = null;
  pendingWins = 0;
  lastEval: [ModeCandidate, ModeCandidate] | null = null;
  constructor(public map: MeterMap) {}

  bar(i: number): Bar {
    while (this.bars.length <= i) {
      this.bars.push({
        hist: new Float64Array(12),
        count: new Float64Array(12),
        bass: new Float64Array(12),
        roots: new Float64Array(12),
        phrase: new Float64Array(12),
        phraseBass: new Float64Array(12),
        voiceHist: new Map(),
        voices: new Map(),
        hits: [],
        pattern: new Set(),
        chords: new Array(this.map.barBeats(this.bars.length)).fill(''),
        groove: new Map(),
        flams: [],
      });
    }
    return this.bars[i];
  }
}

export class AnalysisEngine {
  private options: EngineOptions;
  private voices: Voice[] = [];
  private voiceIndex = new Map<string, number>();
  private notes: Note[] = [];
  /** Note-on times, parallel to `notes`, for binary search. */
  private onTimes: number[] = [];
  private openNotes = new Map<number, number[]>();
  private onsets: Onset[] = [];
  private tracks = new Map<string, ClockTrack>();
  private clockPorts: string[] = [];
  private latest = -Infinity;
  private flush = false;
  private estimate: { beatMs: number; originMs: number; confidence: number; version: number } | null = null;
  private estimateAt = -Infinity;
  private estimateHistory: { t: number; bpm: number }[] = [];
  private derived: Derived | null = null;
  private recent: { t: number; v: number; kind: 0 | 1 | 2 }[] = [];
  private recentClock: number[] = [];
  private totals = { notes: 0, cc: 0, clock: 0, sysex: 0, other: 0 };
  private clockCache: { key: string; figures: ClockFigures } | null = null;
  private tempoHistory: { t: number; bpm: number }[] = [];
  private jitterHistory: { t: number; ms: number }[] = [];
  /** The current meter, with its live confidence. */
  private meter: Meter = FOUR_FOUR;
  /** Meters in force from a downbeat (quarter note) on; the last is the current one. */
  private meterSegs: { fromQ: number; meter: Meter }[] = [{ fromQ: 0, meter: FOUR_FOUR }];
  private meterPending: { key: string; since: number; wins: number; meter: Meter; anchorQ: number } | null = null;
  /** Next quarter note at which the meter is evaluated. */
  private meterNext = 1;
  /** Quarter positions of notes on the grid `meterBase`, filled as needed. */
  private meterBase = '';
  private meterPos: number[] = [];
  private sectionCache: ({ key: string } & Pick<Snapshot, 'notes' | 'timing' | 'groove' | 'repeats' | 'channels'>) | null = null;

  constructor(options: Partial<EngineOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  setOptions(options: Partial<EngineOptions>): void {
    this.options = { ...this.options, ...options };
    this.derived = null;
    this.clockCache = null;
    if (options.clockPort !== undefined) {
      this.tempoHistory = [];
      this.jitterHistory = [];
      const port = this.clockPort();
      const pulses = port ? this.tracks.get(port)!.allPulses : [];
      for (let i = 1; i <= pulses.length; i++) this.pulseHistory(pulses, i);
    }
  }

  reset(): void {
    const options = this.options;
    Object.assign(this, new AnalysisEngine(options));
  }

  push(events: EngineInput[]): void {
    const sorted = events.every((e, i) => i === 0 || events[i - 1].t <= e.t) ? events : [...events].sort((a, b) => a.t - b.t);
    for (const e of sorted) this.message(e);
  }

  private voiceOf(port: string, channel: number): number {
    const id = `${port}:${channel}`;
    let v = this.voiceIndex.get(id);
    if (v === undefined) {
      v = this.voices.length;
      this.voices.push({ id, port, channel, name: `${port} · ch ${channel}`, drums: channel === DRUM_CHANNEL });
      this.voiceIndex.set(id, v);
    }
    return v;
  }

  private track(port: string): ClockTrack {
    let t = this.tracks.get(port);
    if (!t) {
      this.tracks.set(port, (t = new ClockTrack()));
      t.barLine = (q) => this.barLine(q);
    }
    return t;
  }

  private clockPort(): string | null {
    const want = this.options.clockPort;
    // A chosen port that sends no clock (unplugged, unticked, or a file opened since) falls back to the default.
    if (want && this.clockPorts.includes(want)) return want;
    return this.clockPorts[0] ?? null;
  }

  private message(e: EngineInput): void {
    const [status, d1 = 0, d2 = 0] = e.bytes;
    this.latest = Math.max(this.latest, e.t);
    if (status >= 0xf0) {
      if (status === 0xf8) {
        this.totals.clock++;
        this.recentClock.push(e.t);
        if (!this.clockPorts.includes(e.port)) this.clockPorts.push(e.port);
        const tr = this.track(e.port);
        tr.pulse(e.t);
        if (e.port === this.clockPort()) this.pulseHistory(tr.allPulses, tr.allPulses.length);
      } else if (status === 0xfa) {
        this.track(e.port).start();
        this.flush = false;
      } else if (status === 0xfb) {
        this.track(e.port).continue();
        this.flush = false;
      } else if (status === 0xfc) {
        this.track(e.port).stop();
        // The sequence ended: nothing more can arrive inside the flam window, so the last notes need no wait.
        this.flush = true;
      } else if (status === 0xf2) this.track(e.port).songPosition(d1 | (d2 << 7));
      else if (status === 0xf0) this.totals.sysex++;
      else this.totals.other++;
      return;
    }
    const type = status & 0xf0;
    const v = this.voiceOf(e.port, (status & 15) + 1);
    if (type === 0x90 && d2 > 0) {
      this.totals.notes++;
      this.recent.push({ t: e.t, v, kind: 0 });
      const i = this.notes.length;
      this.notes.push({ v, pitch: d1, vel: d2, on: e.t, off: null });
      this.onTimes.push(e.t);
      const k = v * 128 + d1;
      const list = this.openNotes.get(k);
      if (list) list.push(i);
      else this.openNotes.set(k, [i]);
      const drums = this.voices[v].drums;
      const kick = drums && (d1 === 35 || d1 === 36);
      this.onsets.push({ t: e.t, w: (d2 / 127) * (kick ? 2 : !drums && d1 < 48 ? 1.5 : 1) });
    } else if (type === 0x80 || type === 0x90) {
      const list = this.openNotes.get(v * 128 + d1);
      const i = list?.shift();
      if (i !== undefined) {
        this.notes[i].off = e.t;
        if (this.derived?.open.delete(i)) this.addDuration(this.derived, i);
      }
    } else {
      this.recent.push({ t: e.t, v, kind: type === 0xb0 ? 1 : 2 });
      if (type === 0xb0) this.totals.cc++;
      else this.totals.other++;
    }
  }

  /** Clock pulses in a bar of the current meter (84 in 7/8). */
  private barPulses(): number {
    return Math.round(barQuarters(this.meter) * PULSES_PER_QUARTER);
  }

  /** One tempo point per beat and one jitter point per bar of the chosen clock. */
  private pulseHistory(pulses: number[], n: number): void {
    if (n >= 25 && n % 24 === 1) {
      const ms = (pulses[n - 1] - pulses[n - 25]) / 24;
      this.tempoHistory.push({ t: pulses[n - 1], bpm: 60000 / (ms * 24) });
    }
    const bar = this.barPulses();
    if (n >= bar && n % bar === 0) {
      const f = clockFigures(pulses.slice(n - bar, n), this.options.precisionFloorMs, this.options.nominalBpm);
      if (f.jitterMs !== null) this.jitterHistory.push({ t: pulses[n - 1], ms: f.jitterMs });
    }
  }

  // ---- grid ----------------------------------------------------------------------------------------------

  private currentMap(now: number): TimeMap | null {
    const port = this.clockPort();
    const tr = port ? this.tracks.get(port) : undefined;
    if (port && tr?.ready) return clockMap(tr, port);
    this.updateEstimate(now);
    if (this.estimate) return linearMap(this.estimate.originMs, this.estimate.beatMs, 'estimate', `estimate:${this.estimate.version}`);
    if (!this.notes.length) return null;
    return linearMap(this.notes[0].on, FREE_BAR_MS / 4, 'none', 'none');
  }

  private updateEstimate(now: number): void {
    if (now - this.estimateAt < ESTIMATE_EVERY_MS && !(this.flush && this.estimateAt < this.latest)) return;
    this.estimateAt = this.flush ? Math.max(now, this.latest) : now;
    const recent = this.onsets.length > ESTIMATE_ONSETS ? this.onsets.slice(-ESTIMATE_ONSETS) : this.onsets;
    const est = estimateTempo(recent);
    if (!est || est.confidence < 0.3) return;
    const old = this.estimate;
    // Keep bar 1 where the session's first estimate put it: move the new origin by whole bars.
    let origin = est.originMs;
    if (old) {
      const bar = est.beatMs * barQuarters(this.meter);
      origin -= Math.round((origin - old.originMs) / bar) * bar;
    }
    const moved = !old || Math.abs(est.beatMs - old.beatMs) / old.beatMs > 0.0005 || Math.abs(origin - old.originMs) > 3;
    const version = old ? old.version + (moved ? 1 : 0) : 0;
    this.estimate = moved ? { beatMs: est.beatMs, originMs: origin, confidence: est.confidence, version } : { ...old!, confidence: est.confidence };
    this.estimateHistory.push({ t: now, bpm: 60000 / this.estimate.beatMs });
  }

  // ---- meter ---------------------------------------------------------------------------------------------

  /** Evaluate the meter at every quarter note settled on the grid since the last call. */
  private updateMeter(base: TimeMap, settledT: number): void {
    if (base.key !== this.meterBase) {
      this.meterBase = base.key;
      this.meterPos = [];
    }
    const upto = Math.floor(base.beat(settledT) + 1e-6);
    for (; this.meterNext <= upto; this.meterNext++) this.evaluateMeter(base, this.meterNext);
    // The sequence stopped: nothing can flicker any more, so a meter that kept winning to the end is the reading.
    if (this.flush && this.meterPending && this.meterPending.wins >= 2) this.acceptMeter(this.meterPending.meter, this.meterPending.anchorQ);
  }

  /** The meter from a downbeat on; one that starts on the current stretch's first downbeat replaces it. */
  private acceptMeter(m: Meter, anchorQ: number): void {
    const last = this.meterSegs[this.meterSegs.length - 1];
    if (anchorQ <= last.fromQ + 1e-9) last.meter = m;
    else this.meterSegs.push({ fromQ: anchorQ, meter: m });
    this.meter = m;
    this.meterPending = null;
  }

  /** First bar line (quarters) at or after q in the meter in force there. */
  private barLine(q: number): number {
    let seg = this.meterSegs[0];
    for (const s of this.meterSegs) if (s.fromQ <= q + 1e-9) seg = s;
    const len = barQuarters(seg.meter);
    return seg.fromQ + Math.ceil((q - seg.fromQ) / len - 1e-9) * len;
  }

  private evaluateMeter(base: TimeMap, k: number): void {
    const from = k - METER_WINDOW;
    const hi = lastAtOrBefore(this.onTimes, base.time(k) - 1e-6);
    const lo = from > 0 ? lastAtOrBefore(this.onTimes, base.time(from) - 1e-6) + 1 : 0;
    if (hi < lo) return;
    const onsets: MeterOnset[] = [];
    for (let i = lo; i <= hi; i++) {
      const n = this.notes[i];
      const drums = this.voices[n.v].drums;
      const kick = drums && (n.pitch === 35 || n.pitch === 36);
      const pos = (this.meterPos[i] ??= base.beat(n.on));
      onsets.push({
        pos,
        w: (n.vel / 127) * (kick ? 2 : !drums && n.pitch < 48 ? 1.5 : 1),
        stream: drums ? n.v * 128 + n.pitch : -1 - n.v,
        accent: n.vel >= ACCENT_VELOCITY_GTE,
        kick,
      });
    }
    const anchor = this.meterSegs[this.meterSegs.length - 1].fromQ;
    const { meter: m, anchor: slot } = detectMeter(onsets, 4 * from, 4 * k, this.meter, Math.round(anchor * 4));
    const key = meterKey(m);
    if (key === meterKey(this.meter)) {
      this.meter = m;
      this.meterSegs[this.meterSegs.length - 1].meter = m;
      this.meterPending = null;
      return;
    }
    // Hysteresis (proposal §6): a new meter must win at every quarter note for two of its bars before the grid
    // follows; it then starts at the first downbeat of the material it won on.
    const p = this.meterPending?.key === key ? this.meterPending : { key, since: k, wins: 0, meter: m, anchorQ: slot / 4 };
    this.meterPending = { ...p, wins: p.wins + 1, meter: m, anchorQ: slot / 4 };
    if (k - p.since < METER_WIN_BARS * barQuarters(m)) {
      this.meter = { ...this.meter, confidence: Math.min(this.meter.confidence, 1 - m.confidence) };
      return;
    }
    this.acceptMeter(m, this.meterPending.anchorQ);
  }

  // ---- derived state -------------------------------------------------------------------------------------

  private advance(now: number): Derived | null {
    const h = Math.max(now, this.latest);
    const base = this.currentMap(h);
    if (!base) return null;
    const lag = this.flush ? 0 : FLAM_WINDOW_MS.upper;
    if (base.source !== 'none') this.updateMeter(base, h - lag);
    const segs = base.source === 'none' ? [{ fromQ: 0, meter: FOUR_FOUR }] : this.meterSegs;
    const map = meterMap(
      base,
      segs.map((x) => ({ fromQuarter: x.fromQ, count: x.meter.count, quarters: quartersPerBeat(x.meter) })),
      segs.map((x) => `${x.fromQ}:${meterKey(x.meter)}`).join(','),
    );
    let d = this.derived;
    if (!d || d.map.key !== map.key) d = this.derived = new Derived(map);
    // The clock map object is rebuilt each call (new segments), its positions are not.
    d.map = map;
    while (d.cursor < this.notes.length && this.notes[d.cursor].on <= h - lag) this.processNote(d, d.cursor++);
    const settled = map.beat(h - lag) + 1e-6;
    if (d.nextBeat < 0) {
      if (!d.onPos.length) return d;
      d.nextBeat = Math.max(0, Math.floor(d.onPos.find((p) => p !== undefined) ?? 0));
    }
    while (d.nextBeat + 1 <= settled) {
      this.evaluateBeat(d, d.nextBeat++, h);
      const b = map.bar(d.nextBeat);
      if (map.barStart(b) === d.nextBeat) this.evaluateKey(d, b - 1);
    }
    return d;
  }

  private isHarmony(v: number): boolean {
    const voice = this.voices[v];
    return !voice.drums && !this.options.harmonyOff.includes(voice.id);
  }

  private processNote(d: Derived, i: number): void {
    const n = this.notes[i];
    const map = d.map;
    const voice = this.voices[n.v];
    const k = n.v * 128 + n.pitch;
    const prev = d.lastHit.get(k);
    d.lastHit.set(k, n.on);
    // A double trigger from a pad or contact, not a played note (Core spec §4.4).
    if (prev !== undefined && n.on - prev < RETRIGGER_FILTER_MS) return;
    const pos = map.beat(n.on);
    d.onPos[i] = pos;
    // 16ths per counted beat: 4 in x/4, 2 in x/8.
    const spb = 4 * map.quarters(map.bar(pos));
    // From the rounded 16th, so a downbeat played a hair early still belongs to its bar.
    const posR = Math.round(pos * spb) / spb;
    const rawBar = map.bar(posR);
    const steps = map.barBeats(rawBar) * spb;
    const step = Math.min(steps - 1, Math.max(0, Math.round((posR - map.barStart(rawBar)) * spb)));
    const barIdx = Math.max(0, rawBar);
    // Timing works in quarter notes whatever the meter.
    const quarter = map.base.beat(n.on);
    const quarterMs = map.base.beatMs(n.on);
    if (d.firstBar < 0) d.firstBar = barIdx;
    const bar = d.bar(barIdx);
    let grace = false;
    if (voice.drums) {
      for (let j = i + 1; j < this.notes.length; j++) {
        const m = this.notes[j];
        const gap = m.on - n.on;
        if (gap > FLAM_WINDOW_MS.upper) break;
        if (m.v !== n.v || gap < FLAM_WINDOW_MS.lower || !relatedDrums(m.pitch, n.pitch)) continue;
        grace = true;
        const mainBar = d.bar(Math.max(0, map.bar(map.beat(m.on))));
        mainBar.flams.push({ v: n.v, note: m.pitch, spacing: gap });
        break;
      }
    }
    bar.hits.push({ note: n, pos: quarter, beatMs: quarterMs, grace });
    if (!grace) {
      bar.pattern.add((n.v * 128 + n.pitch) * 64 + step);
      if (voice.drums) {
        const gk = n.v * 128 + n.pitch;
        let g = bar.groove.get(gk);
        if (!g) bar.groove.set(gk, (g = new Float64Array(steps * 3)));
        g[step * 3] += n.vel;
        g[step * 3 + 1] += ((quarter * 4 - Math.round(quarter * 4)) / 4) * quarterMs;
        g[step * 3 + 2] += 1;
      }
    }
    // Polyphony: notes of this voice still sounding at this onset.
    let act = d.active.get(n.v);
    if (!act) d.active.set(n.v, (act = []));
    const still = act.filter((j) => this.notes[j].off === null || this.notes[j].off! > n.on);
    still.push(i);
    d.active.set(n.v, still);
    let vb = bar.voices.get(n.v);
    if (!vb) bar.voices.set(n.v, (vb = { count: 0, velSum: 0, velSq: 0, velHist: new Array(VELOCITY_BINS).fill(0), low: 128, high: -1, poly: 0, lowNotes: 0 }));
    vb.count++;
    vb.velSum += n.vel;
    vb.velSq += n.vel * n.vel;
    vb.velHist[Math.min(VELOCITY_BINS - 1, n.vel >> 4)]++;
    vb.low = Math.min(vb.low, n.pitch);
    vb.high = Math.max(vb.high, n.pitch);
    if (n.pitch < BASS_BELOW) vb.lowNotes++;
    vb.poly = Math.max(vb.poly, voice.drums ? 1 : still.length);
    if (!voice.drums) {
      bar.count[n.pitch % 12]++;
      if (n.off !== null) this.addDuration(d, i);
      else d.open.add(i);
      if (this.isHarmony(n.v)) d.harmony.push(i);
    }
  }

  /** A finished non-drum note's duration (s) into the pitch-class histograms of the bars it spans. */
  private addDuration(d: Derived, i: number): void {
    const n = this.notes[i];
    if (n.off === null || d.onPos[i] === undefined) return;
    this.spread(d, n, d.onPos[i], d.map.beat(n.off), (n.off - n.on) / 1000, (bar, pc, w) => {
      bar.hist[pc] += w;
      let vh = bar.voiceHist.get(n.v);
      if (!vh) bar.voiceHist.set(n.v, (vh = new Float64Array(12)));
      vh[pc] += w;
    });
    if (this.isHarmony(n.v)) d.cumHist[n.pitch % 12] += (n.off - n.on) / 1000;
  }

  private spread(d: Derived, n: Note, p0: number, p1: number, seconds: number, add: (bar: Bar, pc: number, w: number) => void): void {
    const map = d.map;
    const len = Math.max(p1 - p0, 1e-9);
    const b0 = Math.max(0, map.bar(p0));
    const b1 = Math.max(b0, map.bar(p1 - 1e-9));
    for (let b = b0; b <= b1; b++) {
      const overlap = Math.min(p1, map.barStart(b + 1)) - Math.max(p0, map.barStart(b));
      if (overlap > 0 || b0 === b1) add(d.bar(b), n.pitch % 12, (b0 === b1 ? 1 : overlap / len) * seconds);
    }
  }

  private evaluateBeat(d: Derived, k: number, h: number): void {
    const map = d.map;
    const barN = map.bar(k);
    const slot = k - map.barStart(barN);
    const down = slot === 0;
    const hNow = map.beat(h);
    const sounding: SoundingNote[] = [];
    const keep: number[] = [];
    let lowestAtStart = Infinity;
    for (const i of d.harmony) {
      const n = this.notes[i];
      const p0 = d.onPos[i];
      const p1 = n.off === null ? hNow : map.beat(n.off);
      if (p1 > k + 1 + EPS) keep.push(i);
      // Notes ending exactly on the beat (within rounding) belong to the previous beat.
      if (p0 >= k + 1 - EPS || p1 <= k + EPS) continue;
      sounding.push({ pitch: n.pitch, start: Math.max(p0, k) * TICKS, end: p1 * TICKS, w: 1 });
      if (p0 <= k + 0.05) lowestAtStart = Math.min(lowestAtStart, n.pitch);
      // Held into a new bar: part of that bar's pattern like a note struck on its downbeat.
      if (down && p0 < k - EPS) d.bar(barN).pattern.add((n.v * 128 + n.pitch) * 64);
    }
    d.harmony = keep;
    if (!sounding.length) return;
    const bar = d.bar(barN);
    if (down) {
      // Phrase starts (every 4 bars from the first): the chord or bass there is strong evidence for home.
      if ((barN - d.firstBar) % 4 === 0) d.phraseBar.add(barN);
    }
    const lowest = lowestAtStart < Infinity ? lowestAtStart : Math.min(...sounding.map((s) => s.pitch));
    bar.bass[lowest % 12]++;
    d.cumBass[lowest % 12]++;
    if (down && d.phraseBar.has(barN)) {
      bar.phraseBass[lowest % 12]++;
      d.cumPhraseBass[lowest % 12]++;
    }
    const found = recogniseChords(sounding, [{ start: k * TICKS, length: TICKS, beat: TICKS }], keySig(d.key));
    if (!found.length) {
      // No new symbol: the chord carries on if it is still sounding.
      if (d.lastChord) bar.chords[slot] = d.lastChord;
      return;
    }
    const sym = found[found.length - 1].symbol;
    const rootPc = pcOfSpelling(sym.root.step, sym.root.alter);
    const bassPc = sym.bass ? pcOfSpelling(sym.bass.step, sym.bass.alter) : null;
    let id = `${rootPc}:${sym.kind}:${bassPc ?? ''}`;
    // Within a bar a moving bass under the same chord (Am, Am/C) or the same notes read from another bass note
    // (Dm7 over F = F6) is not a chord change; on a downbeat it is (C, then C/E).
    if (!down && d.lastChord && id !== d.lastChord) {
      const [r, kind] = d.lastChord.split(':');
      const prevPcs = chordPcs(Number(r), kind).sort().join();
      if ((Number(r) === rootPc && kind === sym.kind) || prevPcs === chordPcs(rootPc, sym.kind).sort().join()) id = d.lastChord;
    }
    const idRoot = Number(id.split(':')[0]);
    bar.chords[slot] = id;
    bar.roots[idRoot]++;
    d.cumRoots[idRoot]++;
    if (down && d.phraseBar.has(barN)) {
      bar.phrase[idRoot]++;
      d.cumPhrase[idRoot]++;
    }
    if (id === d.lastChord) return;
    d.lastChord = id;
    // Confidence: share of the beat's sounding time that falls on chord tones.
    const tones = new Set(chordPcs(rootPc, sym.kind));
    let inside = 0, total = 0;
    for (const s of sounding) {
      const o = Math.min(s.end, (k + 1) * TICKS) - Math.max(s.start, k * TICKS);
      total += o;
      if (tones.has(s.pitch % 12)) inside += o;
    }
    d.chords.push({ beat: k, t: map.time(k), rootPc, kind: sym.kind, bassPc, confidence: total ? inside / total : 0 });
  }

  private windowRange(d: Derived, lastBar: number): [number, number] {
    const w = WINDOW_BARS[this.options.window];
    return [Math.max(d.firstBar < 0 ? 0 : d.firstBar, lastBar - w + 1), lastBar];
  }

  private evaluateKey(d: Derived, b: number): void {
    const [from, to] = this.windowRange(d, b);
    let pcs: Float64Array, bass: Float64Array, roots: Float64Array, phrase: Float64Array, phraseBass: Float64Array;
    if (this.options.window === 'all') {
      pcs = Float64Array.from(d.cumHist);
      bass = d.cumBass;
      roots = d.cumRoots;
      phrase = d.cumPhrase;
      phraseBass = d.cumPhraseBass;
    } else {
      pcs = new Float64Array(12);
      bass = new Float64Array(12);
      roots = new Float64Array(12);
      phrase = new Float64Array(12);
      phraseBass = new Float64Array(12);
      for (let i = from; i <= to && i < d.bars.length; i++) {
        const bar = d.bars[i];
        for (let pc = 0; pc < 12; pc++) {
          bass[pc] += bar.bass[pc];
          roots[pc] += bar.roots[pc];
          phrase[pc] += bar.phrase[pc];
          phraseBass[pc] += bar.phraseBass[pc];
        }
        for (const [v, vh] of bar.voiceHist) if (this.isHarmony(v)) for (let pc = 0; pc < 12; pc++) pcs[pc] += vh[pc];
      }
    }
    this.addOpen(d, pcs, from, to + 1, true);
    const ev = detectMode({ pcs, bass, roots, phrase: phrase.some((x) => x > 0) ? phrase : phraseBass });
    d.lastEval = ev;
    if (!ev) return;
    const best: Key = { tonicPc: ev[0].tonicPc, mode: ev[0].mode };
    if (!d.key) {
      d.key = best;
      d.keyMajorMinor = ev[0].majorMinor;
    } else if (sameKey(best, d.key)) {
      d.pending = null;
      d.pendingWins = 0;
    } else {
      // Hysteresis (proposal §6): a new key must win at two bar ends in a row before the readout changes.
      d.pendingWins = sameKey(best, d.pending) ? d.pendingWins + 1 : 1;
      d.pending = best;
      if (d.pendingWins >= 2) {
        d.key = best;
        d.keyMajorMinor = ev[0].majorMinor;
        d.pending = null;
        d.pendingWins = 0;
      }
    }
    d.keyConf = sameKey(best, d.key) ? ev[0].confidence : sameKey({ tonicPc: ev[1].tonicPc, mode: ev[1].mode }, d.key) ? ev[1].confidence : ev[0].confidence * 0.5;

    d.keys[b] = { key: d.key, conf: d.keyConf, majorMinor: d.keyMajorMinor };
  }

  /** Notes still held: their sounding part (up to the end of the range) into a pitch-class histogram. */
  private addOpen(d: Derived, pcs: Float64Array, fromBar: number, toBarExcl: number, harmonyOnly: boolean, perVoice?: Map<number, Float64Array>): void {
    const map = d.map;
    const hBeat = map.beat(this.latest);
    const msPerBeat = map.beatMs(this.latest);
    for (const i of d.open) {
      const n = this.notes[i];
      if (harmonyOnly && !this.isHarmony(n.v)) continue;
      const p0 = Math.max(d.onPos[i], map.barStart(fromBar));
      const p1 = Math.min(hBeat, map.barStart(toBarExcl));
      if (p1 <= p0) continue;
      const w = ((p1 - p0) * msPerBeat) / 1000;
      pcs[n.pitch % 12] += w;
      if (perVoice) {
        let vh = perVoice.get(n.v);
        if (!vh) perVoice.set(n.v, (vh = new Float64Array(12)));
        vh[n.pitch % 12] += w;
      }
    }
  }

  // ---- snapshot ------------------------------------------------------------------------------------------

  snapshot(now: number): Snapshot {
    const snap = emptySnapshot(now, this.options.window);
    snap.voices = this.voices.map((v) => ({ voice: v.id, port: v.port, channel: v.channel, name: v.name, drums: v.drums }));
    snap.activity = this.activity(now);
    this.clockSection(snap, now);
    const d = this.advance(now);
    if (!d) return snap;
    const map = d.map;
    // Stopped on a bar line: that bar has not begun.
    const hBeat = map.beat(Math.max(now, this.latest)) - (this.flush ? 1e-6 : 0);
    const curBar = Math.max(0, map.bar(hBeat));
    const bpb = map.barBeats(curBar);
    const [from, to] = this.windowRange(d, curBar);
    const gridKnown = map.source !== 'none';
    const beatMs = map.beatMs(now);
    if (gridKnown) {
      // A uniform grid in the current meter, laid so its bar numbers agree with the bars around now.
      const virtualBeat = curBar * bpb + map.beat(now) - map.barStart(curBar);
      snap.grid = { originMs: now - virtualBeat * beatMs, beatMs, beatsPerBar: bpb, source: map.source as 'clock' | 'estimate' };
      snap.meter = { ...this.meter, grouping: this.meter.grouping ? [...this.meter.grouping] : null };
      snap.windowBars = { from: from + 1, to: to + 1 };
      // Clamp into the bar: at a bar line, float error can leave hBeat a hair before the bar map.bar() chose.
      const inBar = Math.min(bpb - 1, Math.max(0, Math.floor(hBeat - map.barStart(curBar) + 1e-6)));
      snap.position = { bar: curBar + 1, beat: inBar + 1 };
    }
    if (map.source === 'estimate' && this.estimate) {
      snap.tempo = { bpm: 60000 / this.estimate.beatMs, source: 'estimate', confidence: this.estimate.confidence, history: downsample(this.estimateHistory.filter((p) => p.t >= map.time(map.barStart(from)))) };
    }
    const tracks = this.clockPort() ? this.tracks.get(this.clockPort()!) : undefined;
    snap.playing = (tracks?.running ?? false) || [...this.openNotes.values()].some((l) => l.length > 0) || now - this.lastNoteOn() < 2000;
    this.keySection(snap, d);
    this.chordSection(snap, d, from, to);
    // Over the whole session one more note changes nothing visible: those figures are recomputed once per bar.
    const key = `${d.serial}:${from}:${to}:${this.options.window === 'all' ? '' : `${d.cursor}:${Math.floor(hBeat * 4)}`}:${snap.key.best?.name}:${this.flush}`;
    if (this.sectionCache?.key !== key) {
      const bars = d.bars.slice(from, to + 1);
      this.notesSection(snap, d, bars, from, to);
      if (gridKnown) {
        this.timingSection(snap, bars);
        this.grooveSection(snap, bars, bpb * 4 * map.quarters(curBar), beatStarts(this.meter));
        this.repeatSection(snap, d, from, to, curBar, hBeat);
      }
      this.channelSection(snap, bars, from, gridKnown ? Math.max(1, Math.min(to + 1, map.barPos(hBeat)) - from) : null);
      this.sectionCache = { key, notes: snap.notes, timing: snap.timing, groove: snap.groove, repeats: snap.repeats, channels: snap.channels };
    } else {
      const { notes, timing, groove, repeats, channels } = this.sectionCache;
      Object.assign(snap, { notes, timing, groove, repeats, channels });
    }
    return snap;
  }

  /**
   * Figures of every bar so far, oldest first (proposal §12, the per-bar export); empty without a beat grid, since
   * bars are then only a fixed stretch of time. Key and chords are those the readouts showed at each bar.
   */
  bars(now: number): BarFigures[] {
    const d = this.advance(now);
    if (!d || d.map.source === 'none' || d.firstBar < 0) return [];
    const map = d.map;
    const out: BarFigures[] = [];
    let held: Derived['keys'][number] | undefined;
    for (let b = d.firstBar; b < d.bars.length; b++) {
      const bar = d.bars[b];
      // The bar still running has no key evaluation yet: the readout then still shows the one before.
      held = d.keys[b] ?? held;
      const key = held?.key ?? null;
      const startMs = map.time(map.barStart(b));
      // A bar line at the very end (a last note-off or Stop on it) opens no bar that was played.
      if (startMs >= Math.max(now, this.latest) - 1e-3) break;
      const beats = map.barBeats(b);
      const quarterMs = (map.time(map.barStart(b + 1)) - startMs) / (beats * map.quarters(b));
      const chords: { id: string; beat: number; symbol: string; numeral: string | null }[] = [];
      bar.chords.forEach((id, slot) => {
        if (!id || (chords.length && chords[chords.length - 1].id === id)) return;
        const [r, kind, bass] = id.split(':');
        const bassPc = bass === '' ? null : Number(bass);
        chords.push({ id, beat: slot + 1, symbol: chordSymbol(Number(r), kind, bassPc, key), numeral: key ? numeral(Number(r), kind, bassPc, key) : null });
      });
      const voices = [...bar.voices].sort((a, c) => a[0] - c[0]).map(([v, vb]): BarVoice => {
        const played: TimedOnset[] = bar.hits.filter((x) => x.note.v === v && !x.grace);
        const f = voiceTiming(played, this.options.precisionFloorMs);
        return { voice: this.voices[v].id, name: this.voices[v].name, notes: vb.count, velocityMean: vb.velSum / vb.count, offsetMs: f.offsetMs, spreadMs: f.spreadMs, swingPct: f.swingPct };
      });
      out.push({
        bar: b + 1,
        startMs,
        bpm: quarterMs > 0 ? 60000 / quarterMs : null,
        meter: { count: beats, unit: Math.round(4 / map.quarters(b)) },
        key: held ? keyGuess(held.key, held.conf, held.majorMinor) : null,
        chords: chords.map(({ beat, symbol, numeral }) => ({ beat, symbol, numeral })),
        voices,
      });
    }
    return out;
  }

  private lastNoteOn(): number {
    return this.notes.length ? this.notes[this.notes.length - 1].on : -Infinity;
  }

  private activity(now: number): Snapshot['activity'] {
    const cut = now - 1000;
    let i = 0;
    while (i < this.recent.length && this.recent[i].t < cut) i++;
    if (i) this.recent.splice(0, i);
    let j = 0;
    while (j < this.recentClock.length && this.recentClock[j] < cut) j++;
    if (j) this.recentClock.splice(0, j);
    const perVoice: Snapshot['activity']['perVoice'] = {};
    for (const r of this.recent) {
      if (r.t > now) continue;
      const id = this.voices[r.v].id;
      const a = (perVoice[id] ??= { notes: 0, cc: 0, other: 0 });
      if (r.kind === 0) a.notes++;
      else if (r.kind === 1) a.cc++;
      else a.other++;
    }
    return { perVoice, clockPerSecond: this.recentClock.filter((t) => t <= now).length, totals: { ...this.totals } };
  }

  private clockSection(snap: Snapshot, now: number): void {
    const port = this.clockPort();
    snap.clock.ports = [...this.clockPorts];
    snap.clock.port = port;
    if (!port) return;
    const tr = this.tracks.get(port)!;
    const pulses = tr.allPulses;
    snap.clock.running = tr.running;
    snap.clock.pulses = pulses.length;
    // Window bars in the current meter (a 7/8 bar is 84 pulses).
    const bar = this.barPulses();
    const n = this.options.window === '4' ? 4 * bar : this.options.window === '16' ? 16 * bar : CLOCK_ALL_PULSES;
    // Recomputed once per beat of new pulses (per bar over the whole session): they barely move in between.
    const key = `${port}:${this.options.window}:${this.options.nominalBpm}:${bar}:${Math.floor(pulses.length / (this.options.window === 'all' ? bar : PULSES_PER_QUARTER))}`;
    if (this.clockCache?.key !== key) this.clockCache = { key, figures: pulses.length >= 3 ? clockFigures(pulses.slice(-n), this.options.precisionFloorMs, this.options.nominalBpm) : NO_CLOCK };
    const f = this.clockCache.figures;
    Object.assign(snap.clock, { jitterMs: f.jitterMs, jitter: f.jitter, tempoPpm: f.tempoPpm, tempoAccuracy: f.tempoAccuracy, stability: f.stability, intervalSpread: f.intervalSpread });
    const from = pulses.length ? pulses[Math.max(0, pulses.length - n)] : now;
    snap.clock.jitterHistory = downsample(this.jitterHistory.filter((p) => p.t >= from));
    if (pulses.length >= 2) {
      const m = Math.min(96, pulses.length - 1);
      const ms = (pulses[pulses.length - 1] - pulses[pulses.length - 1 - m]) / m;
      snap.tempo = { bpm: 60000 / (ms * 24), source: 'clock', confidence: Math.min(1, m / 24), history: downsample(this.tempoHistory.filter((p) => p.t >= from)) };
    }
  }

  private keySection(snap: Snapshot, d: Derived): void {
    const ev = d.lastEval;
    if (!d.key) return;
    snap.key.best = keyGuess(d.key, d.keyConf, d.keyMajorMinor);
    if (!ev) return;
    const other = ev.find((c) => !sameKey({ tonicPc: c.tonicPc, mode: c.mode }, d.key));
    if (other) snap.key.runnerUp = keyGuess({ tonicPc: other.tonicPc, mode: other.mode }, other.confidence, other.majorMinor);
  }

  private notesSection(snap: Snapshot, d: Derived, bars: Bar[], from: number, to: number): void {
    const hist = new Float64Array(12);
    const count = new Float64Array(12);
    const perVoice = new Map<number, Float64Array>();
    for (const bar of bars) {
      for (let pc = 0; pc < 12; pc++) count[pc] += bar.count[pc];
      for (const [v, vh] of bar.voiceHist) {
        let acc = perVoice.get(v);
        if (!acc) perVoice.set(v, (acc = new Float64Array(12)));
        for (let pc = 0; pc < 12; pc++) acc[pc] += vh[pc];
      }
    }
    this.addOpen(d, new Float64Array(12), from, to + 1, false, perVoice);
    for (const [v, vh] of perVoice) {
      snap.notes.perVoice[this.voices[v].id] = Array.from(vh);
      for (let pc = 0; pc < 12; pc++) hist[pc] += vh[pc];
    }
    snap.notes.histogram = Array.from(hist);
    const total = count.reduce((a, b) => a + b, 0);
    snap.notes.total = total;
    const scale = snap.key.best ? new Set(snap.key.best.scale) : null;
    if (!scale || !total) return;
    let outCount = 0, outDur = 0;
    const dur = hist.reduce((a, b) => a + b, 0);
    for (let pc = 0; pc < 12; pc++) {
      if (scale.has(pc)) continue;
      outCount += count[pc];
      outDur += hist[pc];
      if (count[pc]) snap.notes.outside.push({ pc, count: count[pc] });
    }
    snap.notes.outside.sort((a, b) => b.count - a.count);
    snap.notes.outsideByCount = outCount / total;
    snap.notes.outsideByDuration = dur ? outDur / dur : 0;
  }

  private chordSection(snap: Snapshot, d: Derived, from: number, to: number): void {
    const map = d.map;
    const key = d.key;
    const ev = (c: ChordChange): ChordEvent => ({
      bar: map.bar(c.beat) + 1,
      beat: c.beat - map.barStart(map.bar(c.beat)) + 1,
      t: c.t,
      symbol: chordSymbol(c.rootPc, c.kind, c.bassPc, key),
      numeral: key ? numeral(c.rootPc, c.kind, c.bassPc, key) : null,
      confidence: c.confidence,
    });
    const inWindow = d.chords.filter((c) => c.beat >= map.barStart(from) && c.beat < map.barStart(to + 1)).slice(-RECENT_CHORDS);
    snap.chords.recent = inWindow.map(ev);
    const last = d.chords[d.chords.length - 1];
    if (last) snap.chords.now = ev(last);
  }

  private timingSection(snap: Snapshot, bars: Bar[]): void {
    const byVoice = new Map<number, Hit[]>();
    const byNote = new Map<number, Hit[]>();
    const flams = new Map<number, number[]>();
    const noteFlams = new Map<number, number[]>();
    for (const bar of bars) {
      for (const h of bar.hits) {
        let a = byVoice.get(h.note.v);
        if (!a) byVoice.set(h.note.v, (a = []));
        a.push(h);
        if (this.voices[h.note.v].drums) {
          const k = h.note.v * 128 + h.note.pitch;
          let b = byNote.get(k);
          if (!b) byNote.set(k, (b = []));
          b.push(h);
        }
      }
      for (const f of bar.flams) {
        (flams.get(f.v) ?? flams.set(f.v, []).get(f.v)!).push(f.spacing);
        const k = f.v * 128 + f.note;
        (noteFlams.get(k) ?? noteFlams.set(k, []).get(k)!).push(f.spacing);
      }
    }
    const row = (voice: string, name: string, hits: Hit[], fl: number[] | undefined, note?: number): VoiceTiming => {
      const played: TimedOnset[] = hits.filter((h) => !h.grace);
      const f = voiceTiming(played, this.options.precisionFloorMs);
      let ghosts = 0, accents = 0;
      for (const h of hits) {
        if (h.note.vel < GHOST_VELOCITY_LT) ghosts++;
        if (h.note.vel >= ACCENT_VELOCITY_GTE) accents++;
      }
      const r: VoiceTiming = { voice, name, notes: hits.length, ...f, flams: fl?.length ?? 0, flamMs: fl?.length ? fl.reduce((a, b) => a + b, 0) / fl.length : null, ghosts, accents };
      if (note !== undefined) r.note = note;
      return r;
    };
    snap.timing.voices = [...byVoice].sort((a, b) => a[0] - b[0]).map(([v, hits]) => row(this.voices[v].id, this.voices[v].name, hits, flams.get(v)));
    snap.timing.drumNotes = [...byNote]
      .sort((a, b) => a[0] - b[0])
      .map(([k, hits]) => {
        const v = Math.floor(k / 128);
        return row(this.voices[v].id, drumName(k % 128), hits, noteFlams.get(k), k % 128);
      });
  }

  private grooveSection(snap: Snapshot, bars: Bar[], steps: number, beats: number[]): void {
    const sum = new Map<number, Float64Array>();
    snap.groove.beats = beats;
    for (const bar of bars) {
      for (const [k, g] of bar.groove) {
        // Bars of another meter (before a change) do not fit this bar's steps.
        if (g.length !== steps * 3) continue;
        let acc = sum.get(k);
        if (!acc) sum.set(k, (acc = new Float64Array(g.length)));
        for (let i = 0; i < g.length; i++) acc[i] += g[i];
      }
    }
    snap.groove.steps = steps;
    snap.groove.voices = [...sum]
      .sort((a, b) => a[0] - b[0])
      .map(([k, g]): GrooveVoice => {
        const v = this.voices[Math.floor(k / 128)];
        const n = steps;
        const hits = Array.from({ length: n }, (_, s) => g[s * 3 + 2]);
        return {
          voice: v.id,
          note: k % 128,
          name: drumName(k % 128),
          velocity: hits.map((h, s) => (h ? g[s * 3] / h : null)),
          offsetMs: hits.map((h, s) => (h ? g[s * 3 + 1] / h : null)),
          hits,
        };
      });
  }

  private repeatSection(snap: Snapshot, d: Derived, from: number, to: number, curBar: number, hBeat: number): void {
    // Only complete bars: the current one is still being played, unless the sequence stopped in its last beat.
    const done = this.flush && hBeat - d.map.barStart(curBar) >= d.map.barBeats(curBar) - 1;
    const last = Math.min(to, done ? curBar : curBar - 1);
    const first = Math.max(from, last - REPEAT_BARS + 1);
    if (last < first) return;
    const pats: Set<number>[] = [];
    const sigs: string[] = [];
    for (let b = first; b <= last; b++) {
      const bar = d.bars[b];
      pats.push(bar?.pattern ?? new Set());
      sigs.push(bar ? bar.chords.join('|') : '');
    }
    const n = pats.length;
    const sim: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) sim[i][j] = sim[j][i] = i === j ? 1 : similarity(pats[i], pats[j]);
    snap.repeats.similarity = sim;
    snap.repeats.firstBar = first + 1;
    const loop = loopLength(n, (i, j) => sim[i][j], 0.6);
    if (loop) {
      snap.repeats.loopBars = loop.bars;
      snap.repeats.identical = loop.identical;
    }
    // The drums on their own: a 1-bar beat under a 4-bar chord cycle is a 4-bar loop overall but a 1-bar drum loop.
    const drumPats = pats.map((p) => new Set([...p].filter((x) => this.voices[Math.floor(x / (128 * 64))]?.drums)));
    if (drumPats.some((p) => p.size)) {
      const drumLoop = loopLength(n, (i, j) => (i === j ? 1 : similarity(drumPats[i], drumPats[j])), 0.6);
      if (drumLoop) snap.repeats.drumLoopBars = drumLoop.bars;
    }
    const withChords = sigs.map((s) => s.replace(/\|/g, '') !== '');
    const start = withChords.indexOf(true);
    if (start >= 0) {
      const cs = sigs.slice(start);
      const cycle = loopLength(cs.length, (i, j) => (cs[i] === cs[j] ? 1 : 0), 0.75);
      if (cycle) snap.repeats.chordCycleBars = cycle.bars;
    }
  }

  private channelSection(snap: Snapshot, bars: Bar[], from: number, barsCovered: number | null): void {
    const acc = new Map<number, VoiceBar>();
    const perBar = new Map<number, { bar: number; mean: number }[]>();
    const notesByBar = new Map<number, { bar: number; notes: number }[]>();
    for (const [i, bar] of bars.entries()) {
      for (const [v, vb] of bar.voices) {
        if (vb.count) (perBar.get(v) ?? perBar.set(v, []).get(v)!).push({ bar: from + i + 1, mean: vb.velSum / vb.count });
        if (vb.count) (notesByBar.get(v) ?? notesByBar.set(v, []).get(v)!).push({ bar: from + i + 1, notes: vb.count });
        let a = acc.get(v);
        if (!a) acc.set(v, (a = { count: 0, velSum: 0, velSq: 0, velHist: new Array(VELOCITY_BINS).fill(0), low: 128, high: -1, poly: 0, lowNotes: 0 }));
        a.count += vb.count;
        a.velSum += vb.velSum;
        a.velSq += vb.velSq;
        vb.velHist.forEach((x, i) => (a!.velHist[i] += x));
        a.low = Math.min(a.low, vb.low);
        a.high = Math.max(a.high, vb.high);
        a.poly = Math.max(a.poly, vb.poly);
        a.lowNotes += vb.lowNotes;
      }
    }
    snap.channels = [...acc]
      .sort((a, b) => a[0] - b[0])
      .map(([v, a]): ChannelStats => {
        const mean = a.count ? a.velSum / a.count : null;
        return {
          voice: this.voices[v].id,
          name: this.voices[v].name,
          notesPerBar: barsCovered ? a.count / barsCovered : null,
          low: a.count ? a.low : null,
          high: a.count ? a.high : null,
          polyphony: a.poly,
          lowShare: a.count ? a.lowNotes / a.count : null,
          notesByBar: notesByBar.get(v) ?? [],
          velocity: {
            histogram: a.velHist,
            mean,
            sd: mean === null ? null : Math.sqrt(Math.max(0, a.velSq / a.count - mean * mean)),
            perBar: (perBar.get(v) ?? []).slice(-VELOCITY_BARS),
          },
        };
      });
  }
}

function chordPcs(root: number, kind: string): number[] {
  const tpl: Record<string, number[]> = {
    maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9],
    '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10], dim7: [0, 3, 6, 9], add9: [0, 2, 4, 7], '9': [0, 2, 4, 7, 10],
  };
  return (tpl[kind] ?? [0]).map((p) => (p + root) % 12);
}

/** At most `max` points, evenly picked, oldest first. */
function downsample<T>(points: T[], max = 256): T[] {
  if (points.length <= max) return points;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.floor((i * (points.length - 1)) / (max - 1))]);
  return out;
}

export function emptySnapshot(t = 0, window: WindowSize = DEFAULT_OPTIONS.window): Snapshot {
  return {
    t,
    window,
    windowBars: null,
    position: null,
    grid: null,
    meter: null,
    playing: false,
    tempo: { bpm: null, source: 'none', confidence: 0, history: [] },
    clock: {
      port: null,
      ports: [],
      running: false,
      pulses: 0,
      jitterMs: null,
      jitter: null,
      tempoPpm: null,
      tempoAccuracy: null,
      stability: null,
      intervalSpread: null,
      jitterHistory: [],
    },
    key: { best: null, runnerUp: null },
    chords: { now: null, recent: [] },
    notes: { histogram: new Array(12).fill(0), perVoice: {}, outsideByCount: 0, outsideByDuration: 0, outside: [], total: 0 },
    timing: { voices: [] },
    groove: { steps: 16, beats: [0, 4, 8, 12], voices: [] },
    repeats: { loopBars: null, drumLoopBars: null, identical: null, chordCycleBars: null, similarity: [], firstBar: 1 },
    channels: [],
    activity: { perVoice: {}, clockPerSecond: 0, totals: { notes: 0, cc: 0, clock: 0, sysex: 0, other: 0 } },
    voices: [],
  };
}
