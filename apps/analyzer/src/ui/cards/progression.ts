/** Chord progression: the chord changes over the window on a bar timeline, as symbols or Roman numerals. */
import { h } from '@miditools/ui';
import type { ChordEvent, Snapshot } from '../../engine';
import { pretty, srTable, sureClass, waiting } from '../format';
import { memo, pointsAt, rebuildLinked, type CardModule } from './card';

/** The timeline shows at most this many bars (the end of the window); more would make every chord a sliver. */
export const PROGRESSION_BARS = 16;

const text = (c: ChordEvent, view: string) => (view === 'numerals' && c.numeral ? pretty(c.numeral) : pretty(c.symbol));

export const progressionCard: CardModule = {
  id: 'progression',
  title: 'Chord progression',
  explain: 'Which chords came by over the window, and where each one starts?',
  min: { w: 4, h: 3 },
  max: { w: 12, h: 5 },
  size: { w: 8, h: 3 },
  views: [{ id: 'show', label: 'Show', options: [['symbols', 'Symbols'], ['numerals', 'Numerals']], initial: 'symbols' }],
  create() {
    const el = h('div', { class: 'card-body progression' });
    const update = memo(
      ({ bars, bpb, chords, key }, views, env) =>
        rebuildLinked(el, env, () => {
          el.replaceChildren();
          if (!bars || !chords.length) {
            el.append(waiting(env.live ? 'Listening… chords appear on the timeline as they change.' : env.idle));
            return;
          }
          const first = Math.max(bars.from, bars.to - PROGRESSION_BARS + 1);
          const total = (bars.to - first + 1) * bpb;
          const at = (c: ChordEvent) => (c.bar - first) * bpb + (c.beat - 1);
          // The chord already sounding when the timeline starts is drawn from its left edge.
          const before = chords.filter((c) => at(c) <= 0).pop();
          const shown = [...(before ? [before] : []), ...chords.filter((c) => at(c) > 0 && at(c) < total)];
          const track = h('ol', { class: 'prog-track', 'aria-label': `Chord changes, bars ${first} to ${bars.to}` });
          shown.forEach((c, i) => {
            const start = Math.max(0, at(c));
            const end = i + 1 < shown.length ? at(shown[i + 1]) : total;
            const numeral = c.numeral ? `, ${pretty(c.numeral)}` : '';
            const li = h(
              'li',
              {
                class: `prog-chord linkable ${sureClass(c.confidence)}`,
                tabindex: '0',
                'data-key': `${c.bar}:${c.beat}`,
                style: `left:${((start / total) * 100).toFixed(2)}%;width:${(((end - start) / total) * 100).toFixed(2)}%`,
                title: `${pretty(c.symbol)}${numeral} from bar ${c.bar} beat ${c.beat}. Hover or focus to show the bar in the piano roll.`,
                'aria-label': `${pretty(c.symbol)}${numeral}, bar ${c.bar} beat ${c.beat}`,
              },
              text(c, views.show),
            );
            pointsAt(li, env, { kind: 'bar', bar: c.bar });
            track.append(li);
          });
          const n = bars.to - first + 1;
          const every = n > 8 ? 4 : 1;
          const ruler = h('div', { class: 'prog-ruler num dim', 'aria-hidden': 'true' });
          for (let b = first; b <= bars.to; b++)
            if ((b - 1) % every === 0) ruler.append(h('span', { style: `left:${(((b - first) / n) * 100).toFixed(2)}%` }, String(b)));
          el.append(track, ruler);
          if (views.show === 'numerals' && !key) el.append(h('p', { class: 'sub dim' }, 'No key yet, so the chords show as symbols.'));
          el.append(srTable('Chord changes: bar and beat, chord, Roman numeral', ['Bar:beat', 'Chord', 'Numeral'], shown.map((c) => [`${c.bar}:${c.beat}`, pretty(c.symbol), c.numeral ? pretty(c.numeral) : '–'])));
        }),
      (s: Snapshot) => ({ bars: s.windowBars, bpb: s.grid?.beatsPerBar ?? 4, chords: s.chords.recent.map((c) => ({ ...c, t: 0, confidence: Math.round(c.confidence * 20) / 20 })), key: !!s.key.best }),
    );
    return { el, update };
  },
};
