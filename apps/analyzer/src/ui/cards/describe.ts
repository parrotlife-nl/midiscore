/** Describe it (proposal §8): one line in musician language; the detailed view lists every fragment and its confidence. */
import { h } from '@miditools/ui';
import type { Snapshot } from '../../engine';
import { describe, line, type Fragment } from '../describe';
import { waiting } from '../format';
import { memo, type CardModule } from './card';

const pctText = (v: number) => `${Math.round(v * 100)} %`;

export const describeCard: CardModule = {
  id: 'describe',
  title: 'Describe it',
  explain: 'What is playing, in one line? Each part is said only when its detection is sure enough.',
  min: { w: 4, h: 2 },
  max: { w: 12, h: 8 },
  size: { w: 8, h: 3 },
  views: [{ id: 'show', label: 'Show', options: [['short', 'Short'], ['detailed', 'Detailed']], initial: 'short' }],
  create() {
    const el = h('div', { class: 'card-body describe' });
    const update = memo(
      ({ fragments, any }: { fragments: Fragment[]; any: boolean }, views, env) => {
        el.replaceChildren();
        if (!any) {
          el.append(waiting(env.live ? 'Listening… the description appears once there is something to say.' : env.idle));
          return;
        }
        const text = line(fragments);
        el.append(h('p', { class: `line ${text ? '' : 'dim'}`, title: 'Built from the detections below; a part is left out when its detection is not sure enough.' }, text || 'Not sure enough to say anything yet.'));
        if (views.show !== 'detailed') return;
        el.append(
          h(
            'table',
            { class: 'data' },
            h('caption', { class: 'sr-only' }, 'Every part of the description with its confidence'),
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col', title: 'The detection behind this part of the line.' }, 'Part'),
                h('th', { scope: 'col', title: 'What it says when it is sure enough.' }, 'Says'),
                h('th', { scope: 'col', title: 'How sure the detection is, against the share it needs before the line says it.' }, 'Sure'),
              ),
            ),
            h(
              'tbody',
              {},
              ...fragments.map((f) =>
                h(
                  'tr',
                  { class: f.shown ? '' : 'held' },
                  h('th', { scope: 'row' }, f.label),
                  h('td', {}, f.shown ? f.text! : h('span', { class: 'dim' }, `held back: ${f.reason}`)),
                  h('td', { class: 'num' }, f.text === null ? '–' : `${pctText(f.confidence)} / ${pctText(f.threshold)}`),
                ),
              ),
            ),
          ),
        );
      },
      (s: Snapshot) => {
        const fragments = describe(s).map((f) => ({ ...f, confidence: Math.round(f.confidence * 100) / 100 }));
        return { fragments, any: s.notes.total > 0 || s.timing.voices.length > 0 || s.tempo.source !== 'none' };
      },
    );
    return { el, update };
  },
};
