/** ★ What repeats?: loop length, % identical, chord cycle, and density / range / polyphony per channel. */
import { h } from '@miditools/ui';
import { fixed, noteName, pct, srTable, svg, waiting } from '../format';
import type { Snapshot } from '../../engine';
import { memo, type CardModule } from './card';

export const repeatsCard: CardModule = {
  id: 'repeats',
  title: 'What repeats?',
  explain: 'How long is the loop, and how much changes from one pass to the next?',
  min: { w: 4, h: 3 },
  max: { w: 12, h: 8 },
  views: [{ id: 'show', label: 'Show', options: [['bars', 'Bars'], ['map', 'Similarity map']], initial: 'bars' }],
  create() {
    const el = h('div', { class: 'card-body repeats' });
    const update = memo(
      (d, views, env) => {
        el.replaceChildren();
        if (!d.channels.length && d.loopBars === null) {
          el.append(waiting(env.live ? 'Listening… loops show after two passes.' : env.idle));
          return;
        }
        const bars = (n: number | null) => (n === null ? '–' : `${n} bar${n === 1 ? '' : 's'}`);
        el.append(
          h(
            'div',
            { class: 'stats' },
            h('div', { class: 'stat', title: 'The shortest stretch that repeats.' }, h('span', { class: 'big2 num' }, bars(d.loopBars)), h('span', { class: 'dim' }, 'loop')),
            h('div', { class: 'stat', title: 'Share of bars identical to the bar one loop earlier.' }, h('span', { class: 'big2 num' }, pct(d.identical)), h('span', { class: 'dim' }, 'identical')),
            h('div', { class: 'stat', title: 'How many bars before the chords repeat.' }, h('span', { class: 'big2 num' }, bars(d.chordCycleBars)), h('span', { class: 'dim' }, 'chord cycle')),
            // Only when it tells something new: drums that loop with everything else need no second number.
            d.drumLoopBars !== null && d.drumLoopBars !== d.loopBars
              ? h('div', { class: 'stat', title: 'The shortest stretch the drums repeat on their own.' }, h('span', { class: 'big2 num' }, bars(d.drumLoopBars)), h('span', { class: 'dim' }, 'drum loop'))
              : '',
          ),
        );
        if (views.show === 'map') {
          const n = d.similarity.length;
          if (n < 2) el.append(waiting('The map needs at least two bars.'));
          else {
            const g = svg('svg', { class: 'simmap', viewBox: `0 0 ${n} ${n}`, role: 'img', 'aria-label': `Bar-by-bar similarity, bars ${d.firstBar} to ${d.firstBar + n - 1}; brighter is more alike` });
            d.similarity.forEach((row, i) => row.forEach((v, j) => g.append(svg('rect', { x: j, y: i, width: 1, height: 1, 'fill-opacity': v.toFixed(2) }))));
            el.append(
              g,
              srTable(
                'Similarity between bars (0–100%)',
                ['Bar', ...d.similarity.map((_, j) => String(d.firstBar + j))],
                d.similarity.map((row, i) => [String(d.firstBar + i), ...row.map((v) => `${Math.round(v * 100)}%`)]),
              ),
            );
          }
        } else if (d.channels.length) {
          el.append(
            h(
              'table',
              { class: 'data' },
              h('caption', { class: 'sr-only' }, 'Density, range and polyphony per voice'),
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  h('th', { scope: 'col' }, 'Voice'),
                  h('th', { scope: 'col', title: 'Notes per bar on average.' }, 'Notes/bar'),
                  h('th', { scope: 'col', title: 'Lowest and highest note.' }, 'Range'),
                  h('th', { scope: 'col', title: 'Most notes sounding at once.' }, 'Poly'),
                ),
              ),
              h(
                'tbody',
                {},
                ...d.channels.map((c) =>
                  h(
                    'tr',
                    {},
                    h('th', { scope: 'row' }, env.voiceName(c.voice)),
                    h('td', { class: 'num' }, fixed(c.notesPerBar, 1)),
                    h('td', { class: 'num' }, c.low === null || c.high === null ? '–' : `${noteName(c.low, null)}–${noteName(c.high, null)}`),
                    h('td', { class: 'num' }, String(c.polyphony)),
                  ),
                ),
              ),
            ),
          );
        }
      },
      (s: Snapshot) => ({
        loopBars: s.repeats.loopBars,
        drumLoopBars: s.repeats.drumLoopBars,
        identical: s.repeats.identical,
        chordCycleBars: s.repeats.chordCycleBars,
        similarity: s.repeats.similarity.map((r) => r.map((v) => Math.round(v * 100) / 100)),
        firstBar: s.repeats.firstBar,
        channels: s.channels.map((c) => ({ voice: c.voice, notesPerBar: c.notesPerBar === null ? null : Math.round(c.notesPerBar * 10) / 10, low: c.low, high: c.high, polyphony: c.polyphony })),
      }),
    );
    return { el, update };
  },
};
