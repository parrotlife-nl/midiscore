/** Markers (proposal §11): the session's markers on a bar timeline and as a list; open one to see the dashboard then. */
import { h } from '@miditools/ui';
import { markerLabel } from '../markers';
import { waiting } from '../format';
import type { CardEnv, CardModule } from './card';

export const markersCard: CardModule = {
  id: 'markers',
  title: 'Markers',
  explain: 'Where did you drop markers, and what did the analysis say then?',
  min: { w: 3, h: 2 },
  max: { w: 12, h: 5 },
  size: { w: 6, h: 3 },
  views: [],
  create() {
    const el = h('div', { class: 'card-body markers' });
    let lastSig = '';

    const button = (env: CardEnv, id: number, cls: string, attrs: Record<string, string>, ...children: (HTMLElement | string)[]) => {
      const b = h('button', { class: cls, 'data-marker': String(id), 'aria-pressed': String(env.viewing === id), ...attrs }, ...children);
      b.addEventListener('click', () => env.openMarker(id));
      return b;
    };

    const render = (env: CardEnv, lastBar: number) => {
      // Rebuilt buttons keep keyboard focus on the same marker.
      const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('[data-marker]');
      const refocus = focused && el.contains(focused) ? `${focused.className}|${focused.dataset.marker}` : null;
      el.replaceChildren();
      if (!env.markers.length) {
        el.append(waiting('Press M (or the Marker button) while something plays to mark the current bar.'));
        return;
      }
      const span = Math.max(lastBar, ...env.markers.map((m) => m.bar));
      const track = h('div', { class: 'mk-track', role: 'group', 'aria-label': `Markers on bars 1 to ${span}` }, h('span', { class: 'mk-line', 'aria-hidden': 'true' }));
      for (const m of env.markers) {
        const left = span > 1 ? ((m.bar - 1) / (span - 1)) * 100 : 0;
        track.append(button(env, m.id, 'mk-pin num', { style: `left:${left.toFixed(2)}%`, title: `${markerLabel(m)}${m.note ? `: ${m.note}` : ''}. Open to see the dashboard as it was.`, 'aria-label': `${markerLabel(m)}${m.note ? `, ${m.note}` : ''}` }, String(m.id)));
      }
      const ends = h('div', { class: 'mk-ends num dim', 'aria-hidden': 'true' }, h('span', {}, 'bar 1'), h('span', {}, `bar ${span}`));
      const list = h(
        'ol',
        { class: 'mk-list', 'aria-label': 'Markers' },
        ...env.markers.map((m) => h('li', {}, button(env, m.id, 'mk-item', { title: 'Show the dashboard and the piano roll as they were at this marker.' }, h('span', { class: 'num' }, markerLabel(m)), m.note ? h('span', { class: 'dim' }, ` · ${m.note}`) : ''))),
      );
      el.append(track, ends, list);
      if (refocus) {
        const [cls, id] = refocus.split('|');
        el.querySelector<HTMLElement>(`[data-marker="${id}"].${cls.split(' ')[0]}`)?.focus();
      }
    };

    return {
      el,
      update(s, _views, env) {
        const lastBar = s.position?.bar ?? 1;
        const sig = JSON.stringify([env.markers.map((m) => [m.id, m.bar, m.note]), env.viewing, env.markers.length ? lastBar : 0]);
        if (sig === lastSig) return;
        lastSig = sig;
        render(env, lastBar);
      },
    };
  },
};
