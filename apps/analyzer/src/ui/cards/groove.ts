/** ★ How does it groove?: a 16-step strip per drum voice with velocity and timing offset per step. */
import { h } from '@miditools/ui';
import type { GrooveVoice, Snapshot } from '../../engine';
import { fixed, signed, srTable, svg, waiting } from '../format';
import { memo, type CardModule } from './card';

const CELL = 20;
const ROW = 22;

/** One strip: bars for velocity, a tick for the timing offset (left of centre = early). ±30 ms fills half a cell. */
function strip(v: GrooveVoice, steps: number, view: string): SVGSVGElement {
  const g = svg('svg', { class: 'strip', viewBox: `0 0 ${steps * CELL} ${ROW}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  for (let i = 0; i < steps; i++) {
    const x = i * CELL;
    g.append(svg('rect', { class: i % 4 === 0 ? 'cell beat' : 'cell', x: x + 1, y: 1, width: CELL - 2, height: ROW - 2 }));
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
  }
  return g;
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
    const update = memo(
      ({ steps, voices }, views, env) => {
        el.replaceChildren();
        if (!voices.length) {
          el.append(waiting(env.live ? 'Listening… drum voices (channel 10) appear here.' : 'No drums in this session.'));
          return;
        }
        el.append(
          h(
            'div',
            { class: 'strips' },
            ...voices.map((v) => h('div', { class: 'srow' }, h('span', { class: 'sname', title: `${env.voiceName(v.voice)}, note ${v.note}` }, v.name), strip(v, steps, views.show))),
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
      },
      (s: Snapshot) => ({
        steps: s.groove.steps,
        voices: s.groove.voices.map((v) => ({ ...v, velocity: v.velocity.map((x) => (x === null ? null : Math.round(x))), offsetMs: v.offsetMs.map((x) => (x === null ? null : Math.round(x))) })),
      }),
    );
    return { el, update };
  },
};
