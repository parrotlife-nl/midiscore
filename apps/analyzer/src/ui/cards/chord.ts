/** ★ Chord now: the current chord big, the last four chords with Roman numerals. */
import { h } from '@miditools/ui';
import type { ChordEvent, Snapshot } from '../../engine';
import { pretty, sureClass, waiting } from '../format';
import { memo, type CardModule } from './card';

function label(c: ChordEvent, view: string): (HTMLElement | string)[] {
  const sym = pretty(c.symbol);
  const num = c.numeral ? pretty(c.numeral) : null;
  if (view === 'numerals') return [num ?? sym];
  if (view === 'both' && num) return [sym, h('span', { class: 'numeral' }, num)];
  return [sym];
}

export const chordCard: CardModule = {
  id: 'chord',
  title: 'Chord now',
  explain: 'Which chord is playing, and what came before?',
  min: { w: 3, h: 3 },
  max: { w: 6, h: 4 },
  views: [{ id: 'show', label: 'Show', options: [['symbols', 'Symbols'], ['numerals', 'Numerals'], ['both', 'Both']], initial: 'both' }],
  create() {
    const el = h('div', { class: 'card-body chord' });
    const update = memo(
      ({ now, recent }, views, env) => {
        el.replaceChildren();
        if (!now) {
          el.append(h('div', { class: 'big dim' }, '–'), waiting(env.live ? 'Listening… a chord appears when two or more notes sound together.' : 'Nothing playing yet.'));
          return;
        }
        el.append(h('div', { class: `big ${sureClass(now.confidence)}`, title: now.numeral ? `Roman numeral ${pretty(now.numeral)} in the current key.` : 'No key yet, so no Roman numeral.' }, ...label(now, views.show)));
        const last = recent.slice(-4);
        if (last.length)
          el.append(
            h(
              'ol',
              { class: 'chords', 'aria-label': 'Last chords, oldest first' },
              ...last.map((c) => h('li', { class: sureClass(c.confidence) }, h('span', { class: 'num dim' }, `${c.bar}:${c.beat}`), h('span', {}, ...label(c, views.show)))),
            ),
          );
      },
      (s: Snapshot) => ({ now: s.chords.now, recent: s.chords.recent.slice(-4) }),
    );
    return { el, update };
  },
};
