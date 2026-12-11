/** ★ Key: big key and mode, a confidence bar and the runner-up. */
import { h } from '@miditools/ui';
import type { KeyGuess, Snapshot } from '../../engine';
import { pretty, sureClass, waiting } from '../format';
import { memo, type CardModule } from './card';

const keyText = (k: KeyGuess, modes: boolean) => (modes ? pretty(k.name) : `${pretty(k.tonic)} ${k.majorMinor}`);

export const keyCard: CardModule = {
  id: 'key',
  title: 'Key',
  explain: 'Which key and mode does it sound in?',
  min: { w: 3, h: 3 },
  max: { w: 6, h: 4 },
  views: [{ id: 'mode', label: 'Names', options: [['modes', 'Modes'], ['mm', 'Major/minor']], initial: 'modes' }],
  create() {
    const el = h('div', { class: 'card-body key' });
    const update = memo(
      ({ best, runnerUp }, views, env) => {
        el.replaceChildren();
        if (!best) {
          el.append(h('div', { class: 'big dim' }, '–'), waiting(env.live ? 'Listening… the key needs a few bars of pitched notes.' : 'Nothing playing yet.'));
          return;
        }
        const modes = views.mode !== 'mm';
        const conf = Math.round(best.confidence * 100);
        el.append(
          h('div', { class: `big ${sureClass(best.confidence)}` }, keyText(best, modes)),
          h(
            'div',
            { class: 'meter', role: 'meter', 'aria-label': 'Key confidence', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': conf, title: 'How clearly the notes point to this key rather than another.' },
            h('span', { style: `width:${conf}%` }),
          ),
          h('p', { class: 'sub' }, h('span', { class: 'num' }, `${conf}%`), ' sure', best.confidence < 0.35 ? ' (unsure)' : ''),
        );
        if (runnerUp) el.append(h('p', { class: 'sub dim', title: 'The next most likely key.' }, 'or ', keyText(runnerUp, modes), h('span', { class: 'num' }, ` (${Math.round(runnerUp.confidence * 100)}%)`)));
      },
      (s: Snapshot) => s.key,
    );
    return { el, update };
  },
};
