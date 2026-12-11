/** Velocity: how hard each voice plays, as a distribution over the window or as the mean of each bar over time. */
import { h } from '@miditools/ui';
import type { Snapshot } from '../../engine';
import { fixed, srTable, svg, waiting } from '../format';
import { memo, type CardModule } from './card';

const BIN = 16;
const RANGES = Array.from({ length: 8 }, (_, i) => `${i * BIN}–${i * BIN + BIN - 1}`);
const W = 160;
const H = 32;

/** 8 bars, one per 16 velocity steps; height relative to the fullest bin. */
function histogram(bins: number[], label: string): SVGSVGElement {
  const max = Math.max(1, ...bins);
  const bw = W / bins.length;
  const g = svg('svg', { class: 'velchart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label });
  g.append(svg('rect', { class: 'base', x: 0, y: H - 1, width: W, height: 1 }));
  bins.forEach((n, i) => {
    if (!n) return;
    const hgt = Math.max(1, (n / max) * (H - 2));
    g.append(svg('rect', { class: 'bar', x: (i * bw + 1).toFixed(1), y: (H - 1 - hgt).toFixed(1), width: (bw - 2).toFixed(1), height: hgt.toFixed(1) }));
  });
  return g;
}

/** Mean velocity per bar as a line on a fixed 0–127 scale, so a flat line means even playing, not a zoomed wobble. */
function overTime(points: { bar: number; mean: number }[], label: string): SVGSVGElement | HTMLElement {
  if (points.length < 2) return h('span', { class: 'dim sub' }, 'One bar so far.');
  const b0 = points[0].bar;
  const b1 = points[points.length - 1].bar;
  const px = (b: number) => 1 + ((b - b0) / (b1 - b0 || 1)) * (W - 2);
  const py = (v: number) => H - 1 - (v / 127) * (H - 2);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${px(p.bar).toFixed(1)},${py(p.mean).toFixed(1)}`).join('');
  const g = svg('svg', { class: 'velchart spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label });
  g.append(svg('rect', { class: 'base', x: 0, y: H - 1, width: W, height: 1 }), svg('path', { d, 'vector-effect': 'non-scaling-stroke' }));
  return g;
}

export const velocityCard: CardModule = {
  id: 'velocity',
  title: 'Velocity',
  explain: 'How hard does each voice play, and does it change?',
  min: { w: 3, h: 3 },
  max: { w: 8, h: 8 },
  size: { w: 6, h: 4 },
  views: [{ id: 'show', label: 'Show', options: [['histogram', 'Histogram'], ['time', 'Over time']], initial: 'histogram' }],
  create() {
    const el = h('div', { class: 'card-body velocity' });
    const update = memo(
      (channels, views, env) => {
        el.replaceChildren();
        if (!channels.length) {
          el.append(waiting(env.live ? 'Listening… each voice appears here with how hard it plays.' : env.idle));
          return;
        }
        const time = views.show === 'time';
        const allBars = [...new Set(channels.flatMap((c) => c.perBar.map((p) => p.bar)))].sort((a, b) => a - b);
        el.append(
          h(
            'div',
            { class: 'vel-rows' },
            ...channels.map((c) => {
              const name = env.voiceName(c.voice);
              const chart = time
                ? overTime(c.perBar, `${name}: mean velocity per bar, bars ${c.perBar[0]?.bar ?? '–'} to ${c.perBar.at(-1)?.bar ?? '–'}`)
                : histogram(c.histogram, `${name}: how many notes at each velocity, soft (left) to hard (right)`);
              return h(
                'div',
                { class: 'vrow' },
                h('span', { class: 'sname', title: name }, name),
                chart,
                h(
                  'span',
                  { class: 'num sub', title: 'Average velocity (0–127) ± its spread (standard deviation): a small spread is even playing.' },
                  `${fixed(c.mean, 0)} ±${fixed(c.sd, 0)}`,
                ),
              );
            }),
          ),
          h('p', { class: 'sub dim' }, time ? 'Line: average velocity of each bar, 0 at the bottom, 127 at the top.' : 'Bars: notes per velocity range, soft on the left, hard on the right.'),
          time
            ? srTable('Average velocity per bar', ['Voice', ...allBars.map((b) => `Bar ${b}`)], channels.map((c) => [env.voiceName(c.voice), ...allBars.map((b) => fixed(c.perBar.find((p) => p.bar === b)?.mean, 0))]))
            : srTable('Notes per velocity range', ['Voice', ...RANGES, 'Average', 'Spread'], channels.map((c) => [env.voiceName(c.voice), ...c.histogram, fixed(c.mean, 0), fixed(c.sd, 0)])),
        );
      },
      (s: Snapshot) =>
        s.channels.map((c) => ({
          voice: c.voice,
          histogram: c.velocity.histogram,
          mean: c.velocity.mean === null ? null : Math.round(c.velocity.mean),
          sd: c.velocity.sd === null ? null : Math.round(c.velocity.sd),
          perBar: c.velocity.perBar.map((p) => ({ bar: p.bar, mean: Math.round(p.mean) })),
        })),
    );
    return { el, update };
  },
};
