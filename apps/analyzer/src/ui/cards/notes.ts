/**
 * ★ Which notes?: a circle of fifths (or chromatic circle) weighted by use, scale notes against outside notes,
 * % outside the key, and buttons that light outside notes in the piano roll.
 */
import { h } from '@miditools/ui';
import type { KeyGuess, Snapshot } from '../../engine';
import { degreeName, intervalName, pcName, pct, srTable, svg, waiting } from '../format';
import { memo, type CardEnv, type CardModule } from './card';

function labelFor(view: string, pc: number, key: KeyGuess | null) {
  if (view === 'intervals') return intervalName(pc, key);
  if (view === 'degrees') return degreeName(pc, key);
  return pcName(pc, key);
}

export const notesCard: CardModule = {
  id: 'notes',
  title: 'Which notes?',
  explain: 'Which notes are used, and which fall outside the key?',
  min: { w: 3, h: 4 },
  max: { w: 8, h: 7 },
  views: [
    { id: 'labels', label: 'Labels', options: [['names', 'Names'], ['intervals', 'Intervals'], ['degrees', 'Degrees']], initial: 'names' },
    { id: 'circle', label: 'Circle', options: [['fifths', 'Fifths'], ['chromatic', 'Chromatic']], initial: 'fifths' },
  ],
  create() {
    const el = h('div', { class: 'card-body notes' });
    const chart = h('div', { class: 'notes-chart' });
    const side = h('div', { class: 'notes-side' });
    // Buttons live outside the re-rendered part so keyboard focus survives the 10×/s updates.
    const controls = h('div', { class: 'notes-controls', role: 'group', 'aria-label': 'Highlight in the piano roll' });
    const buttons = new Map<number, HTMLButtonElement>();
    const allBtn = h('button', { class: 'btn small', 'aria-pressed': 'false', title: 'Light every note outside the key in the piano roll.' }, 'Highlight outside notes');
    let outsidePcs: number[] = [];
    let envRef: CardEnv | null = null;
    allBtn.addEventListener('click', () => {
      if (!envRef) return;
      const on = outsidePcs.length > 0 && outsidePcs.every((pc) => envRef!.highlight.has(pc));
      envRef.setHighlight(on ? [] : outsidePcs);
    });
    controls.append(allBtn);
    el.append(h('div', { class: 'notes-main' }, chart, side), controls);

    const render = memo(
      (d, views, env) => {
        chart.replaceChildren();
        side.replaceChildren();
        if (d.total === 0) {
          chart.append(waiting(env.live ? 'Listening… notes appear here as they play.' : 'Nothing playing yet.'));
          return;
        }
        const key = d.key;
        const scale = new Set(key?.scale ?? []);
        const max = Math.max(...d.histogram, 1e-9);
        const R = 60;
        const g = svg('svg', { class: 'circle', viewBox: '-90 -90 180 180', role: 'img', 'aria-label': `${views.circle === 'chromatic' ? 'Chromatic circle' : 'Circle of fifths'}: note use, larger dots are used more` });
        for (let i = 0; i < 12; i++) {
          const pc = views.circle === 'chromatic' ? i : (i * 7) % 12;
          const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
          const x = Math.cos(a) * R;
          const y = Math.sin(a) * R;
          const w = d.histogram[pc] / max;
          const inScale = !key || scale.has(pc);
          const lit = env.highlight.has(pc);
          const r = w > 0 ? 4 + Math.sqrt(w) * 12 : 2;
          const cls = ['dot', inScale ? 'in' : 'out', lit ? 'lit' : '', key && pc === key.tonicPc ? 'tonic' : ''].join(' ');
          g.append(svg('circle', { class: cls, cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(1) }));
          const lx = Math.cos(a) * (R + 22);
          const ly = Math.sin(a) * (R + 22);
          g.append(svg('text', { class: inScale ? 'lbl' : 'lbl out', x: lx.toFixed(1), y: (ly + 4).toFixed(1), 'text-anchor': 'middle' }, labelFor(views.labels, pc, key)));
        }
        chart.append(g);
        chart.append(
          srTable(
            'Note use (seconds sounding) and whether each note is in the key',
            ['Note', 'Seconds', 'In key'],
            d.histogram.map((v, pc) => [labelFor(views.labels, pc, key), v.toFixed(1), !key ? '–' : scale.has(pc) ? 'yes' : 'no']).filter((r) => Number(r[1]) > 0),
          ),
        );
        side.append(
          h('div', { class: 'stat', title: 'Share of notes (by count) that fall outside the detected scale.' }, h('span', { class: 'big2 num' }, key ? pct(d.outsideByCount) : '–'), h('span', { class: 'dim' }, ' outside the key')),
          h('p', { class: 'sub dim', title: 'Same, weighted by how long each note sounds.' }, 'by duration ', h('span', { class: 'num' }, key ? pct(d.outsideByDuration) : '–')),
          h('p', { class: 'sub dim' }, key ? 'Filled: in the key · hollow: outside' : 'Waiting for a key to compare against.'),
        );
      },
      (s: Snapshot) => ({ histogram: s.notes.histogram.map((v) => Math.round(v * 10) / 10), outsideByCount: s.notes.outsideByCount, outsideByDuration: s.notes.outsideByDuration, total: s.notes.total, key: s.key.best }),
    );

    return {
      el,
      update(snap, views, env) {
        envRef = env;
        render(snap, views, env);
        const key = snap.key.best;
        outsidePcs = key ? snap.notes.outside.map((o) => o.pc) : [];
        const allOn = outsidePcs.length > 0 && outsidePcs.every((pc) => env.highlight.has(pc));
        allBtn.setAttribute('aria-pressed', String(allOn));
        allBtn.disabled = outsidePcs.length === 0;
        allBtn.classList.toggle('lit', allOn);
        const keep = new Set<number>();
        for (const o of key ? snap.notes.outside.slice(0, 6) : []) {
          keep.add(o.pc);
          let b = buttons.get(o.pc);
          if (!b) {
            const pc = o.pc;
            b = h('button', { class: 'btn small num', title: 'Light this note in the piano roll.' });
            b.addEventListener('click', () => {
              if (!envRef) return;
              const cur = new Set(envRef.highlight);
              if (cur.has(pc)) cur.delete(pc);
              else cur.add(pc);
              envRef.setHighlight([...cur]);
            });
            buttons.set(o.pc, b);
            controls.append(b);
          }
          b.textContent = `${pcName(o.pc, key)} × ${o.count}`;
          b.setAttribute('aria-pressed', String(env.highlight.has(o.pc)));
          b.classList.toggle('lit', env.highlight.has(o.pc));
        }
        for (const [pc, b] of buttons) {
          if (keep.has(pc)) continue;
          b.remove();
          buttons.delete(pc);
        }
      },
    };
  },
};
