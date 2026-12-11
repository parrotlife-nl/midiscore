/** ★ In time?: push/pull per voice, tightness, swing, flams, and clock jitter. The table is the chart. */
import { VERDICT_EXPLANATIONS } from '@miditools/core';
import { h } from '@miditools/ui';
import type { Snapshot, VoiceTiming } from '../../engine';
import { fixed, signed, verdictWord, waiting } from '../format';
import { memo, type CardModule } from './card';

/** Bar from the centre line: left = ahead (push), right = behind (laid back). Full width = a quarter of a 16th. */
function pushBar(v: VoiceTiming): HTMLElement {
  const p = v.offsetPct16;
  const bar = h('span', { class: 'pp', 'aria-hidden': 'true' }, h('span', { class: 'mid' }));
  if (p !== null) {
    const w = Math.min(50, (Math.abs(p) / 25) * 50);
    bar.append(h('span', { class: 'fill', style: p < 0 ? `right:50%;width:${w}%` : `left:50%;width:${w}%` }));
  }
  return bar;
}

function offsetText(v: VoiceTiming, unit: string): string {
  const val = unit === 'pct' ? v.offsetPct16 : v.offsetMs;
  if (val === null) return '–';
  // Within 2 ms (or 2% of a 16th) nobody hears a push or a drag.
  const word = Math.abs(val) < 2 ? 'on' : val < 0 ? 'ahead' : 'behind';
  return `${signed(val, unit === 'pct' ? 0 : 1)}${unit === 'pct' ? '%' : ' ms'} ${word}`;
}

export const timingCard: CardModule = {
  id: 'timing',
  title: 'In time?',
  explain: 'Does each voice push or lay back, and how tight is it?',
  min: { w: 4, h: 4 },
  max: { w: 12, h: 8 },
  views: [{ id: 'unit', label: 'Unit', options: [['ms', 'ms'], ['pct', '% of a 16th']], initial: 'ms' }],
  create() {
    const el = h('div', { class: 'card-body timing' });
    const update = memo(
      ({ voices, jitterMs, jitter }, views, env) => {
        el.replaceChildren();
        if (!voices.length) {
          el.append(waiting(env.live ? 'Listening… timing needs a beat grid and a few notes per voice.' : 'Nothing playing yet.'));
          return;
        }
        const unit = views.unit;
        el.append(
          h(
            'table',
            { class: 'data' },
            h('caption', { class: 'sr-only' }, 'Timing per voice'),
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, 'Voice'),
                h('th', { scope: 'col', title: 'Mean offset from the grid: ahead (push) or behind (laid back).' }, 'Push / pull'),
                h('th', { scope: 'col', title: 'Tightness: how much the timing varies around its own average (spread).' }, 'Tight?'),
                h('th', { scope: 'col', title: 'Long note’s share of a swung pair; 50% is straight.' }, 'Swing'),
                h('th', { scope: 'col', title: 'Near-simultaneous double hits of one note, with their average spacing.' }, 'Flams'),
              ),
            ),
            h(
              'tbody',
              {},
              ...voices.map((v) =>
                h(
                  'tr',
                  {},
                  h('th', { scope: 'row' }, env.voiceName(v.voice)),
                  h('td', {}, h('div', { class: 'ppcell' }, pushBar(v), h('span', { class: 'num' }, offsetText(v, unit)))),
                  h(
                    'td',
                    { title: v.spread ? `${v.spread.reason} ${VERDICT_EXPLANATIONS[v.spread.verdict]}` : 'Not enough notes yet.' },
                    verdictWord(v.spread),
                    v.spreadMs !== null ? h('span', { class: 'num dim' }, ` ${fixed(v.spreadMs, 1)} ms`) : '',
                  ),
                  h('td', { class: 'num' }, v.swingPct !== null ? `${Math.round(v.swingPct)}%${v.swingGrid ? ` ${v.swingGrid}` : ''}` : '–'),
                  h('td', { class: 'num' }, v.flams ? `${v.flams}${v.flamMs !== null ? ` · ${fixed(v.flamMs, 0)} ms` : ''}` : '0'),
                ),
              ),
            ),
          ),
        );
        el.append(
          h(
            'p',
            { class: 'sub', title: 'Clock jitter (P99): how unevenly the clock pulses arrive.' },
            'Clock jitter ',
            jitterMs !== null ? h('span', { class: 'num' }, `${fixed(jitterMs, 2)} ms `) : h('span', { class: 'dim' }, 'no clock '),
            jitter ? h('strong', {}, verdictWord(jitter)) : '',
          ),
        );
      },
      (s: Snapshot) => ({ voices: s.timing.voices, jitterMs: s.clock.jitterMs, jitter: s.clock.jitter }),
    );
    return { el, update };
  },
};
