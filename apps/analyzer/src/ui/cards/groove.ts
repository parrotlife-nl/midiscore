/** ★ How does it groove?: a strip of 16th steps (one bar) per drum voice with velocity and timing offset per step. */
import { h } from '@miditools/ui';
import type { GrooveVoice, Snapshot } from '../../engine';
import { fixed, signed, srTable, svg, waiting } from '../format';
import { memo, pointsAt, rebuildLinked, type CardEnv, type CardModule } from './card';

const CELL = 20;
const ROW = 22;

/** One strip: bars for velocity, a tick for the timing offset (left of centre = early). ±30 ms fills half a cell. */
function strip(v: GrooveVoice, steps: number, beats: Set<number>, view: string, env: CardEnv): SVGSVGElement {
  const g = svg('svg', { class: 'strip', viewBox: `0 0 ${steps * CELL} ${ROW}`, preserveAspectRatio: 'none', role: 'group', 'aria-label': `${v.name}: steps with hits` });
  for (let i = 0; i < steps; i++) {
    const x = i * CELL;
    g.append(svg('rect', { class: beats.has(i) ? 'cell beat' : 'cell', x: x + 1, y: 1, width: CELL - 2, height: ROW - 2 }));
    const vel = v.velocity[i];
    if (vel === null || vel === undefined) continue;
    if (view !== 'timing') {
      const hgt = Math.max(2, (vel / 127) * (ROW - 4));
      g.append(svg('rect', { class: 'vel', x: x + 4, y: ROW - 2 - hgt, width: CELL - 8, height: hgt }));
    }
    const off = v.offsetMs[i];
    if (view !== 'velocity' && off !== null && off !== undefined) {
      const cx = x + CELL / 2 + Math.max(-1, Math.min(1, off / 30)) * (CELL / 2 - 1);
      g.append(svg('rect', { class: 'off', x: (cx - 1).toFixed(1), y: 1, width: 2, height: ROW - 2 }));
    }
    // On top of a step with hits: hovering or focusing it lights those hits in the piano roll. One zone per card is
    // in the tab order; the arrow keys move between them (roving tabindex), so the keyboard can point at steps too.
    const timing = off === null || off === undefined ? 'no timing' : `${signed(off, 0)} ms`;
    const zone = svg('rect', { class: 'zone', 'data-step': i, 'data-key': `${v.voice}|${v.note}|${i}`, tabindex: '-1', role: 'img', 'aria-label': `${v.name}, step ${i + 1}: velocity ${fixed(vel, 0)}, ${timing}`, x, y: 0, width: CELL, height: ROW });
    pointsAt(zone, env, { kind: 'step', voice: v.voice, note: v.note, step: i, steps });
    g.append(zone);
  }
  return g;
}

/** Arrow keys between the zones: left and right along a strip, up and down to the nearest step of the next strip. */
function moveFocus(e: KeyboardEvent, el: HTMLElement) {
  const zone = (e.target as Element).closest?.('.zone');
  if (!(zone instanceof SVGElement)) return;
  const rows = [...el.querySelectorAll('.strip')].map((r) => [...r.querySelectorAll<SVGElement>('.zone')]).filter((r) => r.length);
  const r = rows.findIndex((row) => row.includes(zone));
  const i = rows[r].indexOf(zone);
  const step = (z: SVGElement) => Number(z.dataset.step);
  let next: SVGElement | undefined;
  if (e.key === 'ArrowRight') next = rows[r][i + 1];
  else if (e.key === 'ArrowLeft') next = rows[r][i - 1];
  else if (e.key === 'Home') next = rows[r][0];
  else if (e.key === 'End') next = rows[r].at(-1);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const row = rows[r + (e.key === 'ArrowDown' ? 1 : -1)];
    next = row?.reduce((a, z) => (Math.abs(step(z) - step(zone)) < Math.abs(step(a) - step(zone)) ? z : a));
  } else return;
  // The arrows would scroll the card otherwise.
  e.preventDefault();
  if (!next) return;
  zone.setAttribute('tabindex', '-1');
  next.setAttribute('tabindex', '0');
  next.focus();
}

export const grooveCard: CardModule = {
  id: 'groove',
  title: 'How does it groove?',
  explain: 'Where do the drum hits fall in the bar, how hard, how early or late?',
  min: { w: 4, h: 3 },
  max: { w: 12, h: 8 },
  views: [{ id: 'show', label: 'Show', options: [['velocity', 'Velocity'], ['timing', 'Timing'], ['both', 'Both']], initial: 'both' }],
  create() {
    const el = h('div', { class: 'card-body groove' });
    el.addEventListener('keydown', (e) => moveFocus(e, el));
    // The zone in the tab order: the last one focused, kept across rebuilds.
    let tabStop: string | null = null;
    el.addEventListener('focusin', (e) => {
      const key = (e.target as SVGElement).dataset?.key;
      if (key) tabStop = key;
    });
    const update = memo(
      ({ steps, beats, voices }, views, env) =>
        rebuildLinked(el, env, () => {
          const beatSet = new Set(beats);
          el.replaceChildren();
          if (!voices.length) {
            el.append(waiting(env.live ? 'Listening… drum voices (channel 10) appear here.' : 'No drums in this session.'));
            return;
          }
          el.append(
            h(
              'div',
              { class: 'strips' },
              ...voices.map((v) => h('div', { class: 'srow' }, h('span', { class: 'sname', title: `${env.voiceName(v.voice)}, note ${v.note}` }, v.name), strip(v, steps, beatSet, views.show, env))),
            ),
            h('p', { class: 'sub dim' }, views.show === 'timing' ? 'Tick left of centre: early; right: late (±30 ms at the edge).' : views.show === 'velocity' ? 'Bar height: average velocity on that step.' : 'Bars: velocity · tick: early (left) or late (right).'),
          );
          el.append(
            srTable(
              'Drum hits per 16th step: average velocity and timing offset (ms)',
              ['Drum', ...Array.from({ length: steps }, (_, i) => `Step ${i + 1}`)],
              voices.map((v) => [
                v.name,
                ...Array.from({ length: steps }, (_, i) => (v.velocity[i] === null ? '–' : `${fixed(v.velocity[i], 0)} / ${v.offsetMs[i] === null ? '–' : signed(v.offsetMs[i]!, 0)}`)),
              ]),
            ),
          );
          const zones = [...el.querySelectorAll<SVGElement>('.zone')];
          (zones.find((z) => z.dataset.key === tabStop) ?? zones[0])?.setAttribute('tabindex', '0');
        }),
      (s: Snapshot) => ({
        steps: s.groove.steps,
        // Beat starts from the meter: 6/8 marks steps 1 and 7, 7/8 2+2+3 steps 1, 5 and 9.
        beats: s.groove.beats,
        voices: s.groove.voices.map((v) => ({ ...v, velocity: v.velocity.map((x) => (x === null ? null : Math.round(x))), offsetMs: v.offsetMs.map((x) => (x === null ? null : Math.round(x))) })),
      }),
    );
    return { el, update };
  },
};
