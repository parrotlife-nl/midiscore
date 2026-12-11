// @vitest-environment jsdom
/** Markers (proposal §11) and card ↔ piano-roll linking (§10). */
import { beforeAll, describe, expect, test } from 'vitest';
import { emptySnapshot, fileToInputs, type Grid, type Snapshot } from '../src/engine';
import { CARDS } from '../src/ui/cards';
import type { CardEnv } from '../src/ui/cards/card';
import { barBeats, linkedNote, sameLink, stepOf, type Link } from '../src/ui/link';
import { markerLabel, Markers, NOTE_MAX } from '../src/ui/markers';
import { smf, type N } from '../../../tests/fixtures/build';
import { stream } from './helpers';

/** 4 bars of C–Am–F–G with a kick on every beat and a snare on 2 and 4, at 120 BPM with clock. */
function session(): Snapshot {
  const n: N[] = [];
  const chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
  for (let bar = 0; bar < 4; bar++) {
    const b = bar * 1920;
    for (const p of chords[bar]) n.push({ ch: 1, p, on: b, len: 1800, v: 80 });
    for (let beat = 0; beat < 4; beat++) n.push({ ch: 9, p: 36, on: b + beat * 480, len: 60, v: 100 });
    for (const beat of [1, 3]) n.push({ ch: 9, p: 38, on: b + beat * 480, len: 60, v: 90 });
  }
  return stream(fileToInputs(smf(n, { bpm: 120 }), { clock: true, port: 'file' }), { window: 'all' }).final;
}

function env(over: Partial<CardEnv> = {}): CardEnv & { links: (Link | null)[]; opened: number[] } {
  const links: (Link | null)[] = [];
  const opened: number[] = [];
  return {
    portName: (p) => p,
    voiceName: (v) => v,
    highlight: new Set(),
    setHighlight: () => {},
    live: false,
    idle: 'Nothing playing yet.',
    setLink: (l) => links.push(l),
    markers: [],
    viewing: null,
    openMarker: (id) => opened.push(id),
    ...over,
    links,
    opened,
  };
}

function render(id: string, snap: Snapshot, e: CardEnv, views: Record<string, string> = {}) {
  const mod = CARDS[id];
  const body = mod.create();
  document.body.replaceChildren(body.el);
  body.update(snap, { ...Object.fromEntries(mod.views.map((g) => [g.id, g.initial])), ...views }, e);
  return body;
}

let snap: Snapshot;
beforeAll(() => {
  snap = session();
});

describe('markers', () => {
  test('a marker is dropped at the current bar with a copy of the analysis', () => {
    const ms = new Markers();
    expect(ms.drop(emptySnapshot())).toBeNull(); // no grid, no bar to mark
    const live = structuredClone(snap);
    const m = ms.drop(live)!;
    expect(m).toMatchObject({ id: 1, bar: snap.position!.bar, beat: snap.position!.beat, t: snap.t, note: '' });
    expect(markerLabel(m)).toBe(`Marker 1 · bar ${snap.position!.bar}`);
    // The stored analysis is kept as it was, whatever happens to the live snapshot afterwards.
    live.key.best = null;
    live.chords.recent = [];
    expect(m.snapshot.key.best?.name).toBe(snap.key.best!.name);
    expect(m.snapshot.chords.recent).toHaveLength(snap.chords.recent.length);
    expect(ms.drop(snap)!.id).toBe(2);
  });

  test('a short note: trimmed, one line, at most 80 characters', () => {
    const ms = new Markers();
    const m = ms.drop(snap)!;
    expect(ms.setNote(m.id, '  verse\n starts  ')!.note).toBe('verse starts');
    expect(ms.setNote(m.id, 'x'.repeat(200))!.note).toHaveLength(NOTE_MAX);
    expect(ms.setNote(99, 'nope')).toBeUndefined();
  });

  test('markers are plain data: a JSON round trip gives them back unchanged', () => {
    const ms = new Markers();
    ms.drop(snap);
    ms.setNote(ms.drop(snap)!.id, 'drop');
    const back = JSON.parse(JSON.stringify(ms));
    expect(back).toEqual(ms.toJSON());
    expect(back.markers[1]).toMatchObject({ id: 2, note: 'drop' });
    expect(back.markers[1].snapshot).toEqual(snap);
    ms.clear();
    expect(ms.list).toEqual([]);
    expect(ms.drop(snap)!.id).toBe(1); // a new session counts from 1 again
  });

  test('the Markers card lists them on a timeline; clicking or Enter opens one', () => {
    const ms = new Markers();
    const a = ms.drop(snap)!;
    ms.setNote(a.id, 'intro');
    ms.drop({ ...snap, position: { bar: 1, beat: 1 } });
    const e = env({ markers: ms.list, viewing: 2 });
    const { el } = render('markers', snap, e);
    const pins = el.querySelectorAll<HTMLButtonElement>('.mk-track .mk-pin');
    expect([...pins].map((p) => p.textContent)).toEqual(['1', '2']);
    expect(pins[0].getAttribute('aria-label')).toBe(`Marker 1 · bar ${a.bar}, intro`);
    expect(el.querySelector('.mk-list')!.textContent).toContain(`Marker 1 · bar ${a.bar} · intro`);
    expect(pins[1].getAttribute('aria-pressed')).toBe('true');
    pins[0].click();
    // Enter on a focused button is a click (native buttons); the list items open the same marker.
    el.querySelector<HTMLButtonElement>('.mk-list [data-marker="2"]')!.click();
    expect(e.opened).toEqual([1, 2]);
  });
});

describe('linking', () => {
  const grid: Grid = { originMs: 1000, beatMs: 500, beatsPerBar: 4, source: 'clock' };

  test('bars and steps on the roll’s beat grid', () => {
    expect(barBeats(3, grid)).toEqual([8, 12]);
    expect(stepOf(1000, grid, 16)).toBe(0);
    expect(stepOf(1000 + 500, grid, 16)).toBe(4); // beat 2
    expect(stepOf(1000 + 2000 + 125 + 10, grid, 16)).toBe(1); // a 16th later in bar 2, a little late
    expect(stepOf(1000 + 2000 - 20, grid, 16)).toBe(0); // just early for the next bar's downbeat
    expect(stepOf(1000 + 250, { ...grid, beatsPerBar: 6 }, 12)).toBe(1); // 6/8: eighth beats, 2 steps each
  });

  test('a step link matches only that voice, note and step', () => {
    const link: Link = { kind: 'step', voice: 'file:10', note: 38, step: 4, steps: 16 };
    const at = (start: number, pitch = 38, voice = 'file:10') => linkedNote(link, { voice, pitch, start }, grid);
    expect(at(1500)).toBe(true);
    expect(at(3500)).toBe(true); // the same step in the next bar
    expect(at(2000)).toBe(false);
    expect(at(1500, 36)).toBe(false);
    expect(at(1500, 38, 'file:9')).toBe(false);
    expect(linkedNote(link, { voice: 'file:10', pitch: 38, start: 1500 }, null)).toBe(false);
    expect(linkedNote({ kind: 'bar', bar: 1 }, { voice: 'file:10', pitch: 38, start: 1500 }, grid)).toBe(false);
    expect(sameLink(link, { ...link })).toBe(true);
    expect(sameLink(link, null)).toBe(false);
  });

  test('hovering or focusing a chord points at its bar; leaving lets go', () => {
    for (const id of ['progression', 'chord']) {
      const e = env();
      const { el } = render(id, snap, e);
      const chord = el.querySelector<HTMLElement>(id === 'chord' ? '.chords li' : '.prog-chord')!;
      chord.dispatchEvent(new Event('pointerenter'));
      chord.dispatchEvent(new Event('pointerleave'));
      chord.dispatchEvent(new FocusEvent('focus'));
      const bar = Number(chord.textContent!.match(/^(\d+):/)?.[1] ?? chord.getAttribute('aria-label')!.match(/bar (\d+)/)![1]);
      expect(e.links, id).toEqual([{ kind: 'bar', bar }, null, { kind: 'bar', bar }]);
    }
  });

  test('the progression timeline shows each chord once, as numerals in that view', () => {
    const { el } = render('progression', snap, env(), { show: 'numerals' });
    expect([...el.querySelectorAll('.prog-chord')].map((c) => c.textContent)).toEqual(['I', 'vi', 'IV', 'V']);
  });

  test('hovering a groove step points at its hits', () => {
    const e = env();
    const { el } = render('groove', snap, e);
    const row = [...el.querySelectorAll('.srow')].find((r) => r.querySelector('.sname')!.textContent === 'snare')!;
    expect(row.querySelectorAll('.zone')).toHaveLength(2); // only steps with hits
    row.querySelector('.zone[data-step="4"]')!.dispatchEvent(new Event('pointerenter'));
    expect(e.links).toEqual([{ kind: 'step', voice: 'file:10', note: 38, step: 4, steps: 16 }]);
  });
});
