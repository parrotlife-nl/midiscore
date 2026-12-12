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
    nominalBpm: null,
    setNominalBpm: () => {},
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

  /** The session with one more chord at the next bar: Chord now's list and the timeline move on. */
  function nextChord(from: Snapshot): Snapshot {
    const s = structuredClone(from);
    const last = s.chords.recent.at(-1)!;
    const c = { ...last, bar: last.bar + 1, beat: 1, t: last.t + 2000, symbol: 'Dm', numeral: 'ii' };
    s.chords.recent.push(c);
    s.chords.now = c;
    s.windowBars = { from: s.windowBars!.from, to: c.bar };
    return s;
  }

  test('a new chord rebuilds the list: focus stays on the same bar:beat, and a link from a chord that is gone is let go', () => {
    for (const [id, sel] of [['chord', '.chords li'], ['progression', '.prog-chord']] as const) {
      const e = env();
      const body = render(id, snap, e);
      const views = Object.fromEntries(CARDS[id].views.map((g) => [g.id, g.initial]));
      const items = () => [...body.el.querySelectorAll<HTMLElement>(sel)];
      // A chord that is still there after the rebuild keeps the focus, and so its link.
      const kept = items().at(-1)!;
      const key = kept.dataset.key!;
      kept.focus();
      const s2 = nextChord(snap);
      body.update(s2, views, e);
      expect(items().at(-1)!.dataset.key, id).not.toBe(key); // rebuilt, with the new chord last
      expect((document.activeElement as HTMLElement).dataset.key, id).toBe(key);
      expect(document.activeElement, id).not.toBe(kept);
      expect(e.links.at(-1), id).toEqual({ kind: 'bar', bar: Number(key.split(':')[0]) });
      // Chord now keeps only the last four: the oldest drops out, and the bar it pointed at is let go.
      if (id === 'chord') {
        items()[0].focus();
        body.update(nextChord(s2), views, e);
        expect(e.links.at(-1), id).toBeNull();
      }
      // A hovered chord is a new node after the rebuild: the link is let go until the pointer moves onto one again.
      (document.activeElement as HTMLElement).blur();
      items()[1].dispatchEvent(new Event('pointerenter'));
      expect(e.links.at(-1), id).not.toBeNull();
      body.update(nextChord(nextChord(s2)), views, e);
      expect(e.links.at(-1), id).toBeNull();
    }
  });

  test('the keyboard reaches the groove steps: one tab stop, arrows move, focus points and blur lets go', () => {
    const e = env();
    const body = render('groove', snap, e);
    const zones = [...body.el.querySelectorAll<SVGElement>('.zone')];
    expect(zones.filter((z) => z.getAttribute('tabindex') === '0')).toHaveLength(1);
    const first = zones.find((z) => z.getAttribute('tabindex') === '0')!;
    first.focus();
    expect(e.links.at(-1)).toMatchObject({ kind: 'step', step: 0 });
    const key = (k: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('ArrowRight');
    expect(e.links.at(-1)).toMatchObject({ kind: 'step', step: 4 });
    expect(document.activeElement!.getAttribute('tabindex')).toBe('0');
    expect(first.getAttribute('tabindex')).toBe('-1');
    const kick = (document.activeElement as SVGElement).dataset.key!;
    key('ArrowDown');
    const below = document.activeElement as SVGElement;
    expect(below.dataset.key).not.toBe(kick);
    expect(Number(below.dataset.step)).toBe(4); // the nearest step on the next strip
    expect(below.getAttribute('aria-label')).toMatch(/step 5: velocity \d+/);
    below.blur();
    expect(e.links.at(-1)).toBeNull();
  });
});

describe('MIDI activity history', () => {
  test('opening a marker (an older snapshot) keeps the sparkline history', () => {
    const at = (t: number) => {
      const s = emptySnapshot(t);
      s.voices = [{ voice: 'demo:1', port: 'demo', channel: 1, name: 'demo · ch 1', drums: false }];
      s.activity.perVoice = { 'demo:1': { notes: 4 + (t % 3), cc: 0, other: 0 } };
      return s;
    };
    const e = env();
    const body = render('activity', at(0), e, { show: 'sparklines' });
    for (const t of [250, 500, 750, 1000]) body.update(at(t), { show: 'sparklines' }, e);
    const label = () => body.el.querySelector('.spark')?.getAttribute('aria-label') ?? null;
    expect(label()).toMatch(/over the last 1 seconds/);
    body.update(at(300), { show: 'sparklines' }, { ...e, viewing: 1 });
    expect(label()).toMatch(/over the last 1 seconds/);
    body.update(at(1250), { show: 'sparklines' }, e);
    body.update(at(1500), { show: 'sparklines' }, e);
    expect(label()).toMatch(/over the last 2 seconds/); // 7 samples: nothing was cleared
  });
});

