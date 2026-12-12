/** ★ Tempo: big BPM, where it comes from (clock or estimate), a stability sparkline and the clock stability verdict. */
import { VERDICT_EXPLANATIONS } from '@miditools/core';
import { h } from '@miditools/ui';
import { fixed, sparkline, srTable, sureClass, verdictWord, waiting } from '../format';
import type { Snapshot } from '../../engine';
import { memo, type CardEnv, type CardModule } from './card';

export const DEVICE_BPM_MIN = 20;
export const DEVICE_BPM_MAX = 300;
export const ACCURACY_NEEDS_TEMPO = 'Enter the tempo set on the device to see how accurate its clock is.';

// Core's tempoAccuracy counts + when the pulses come too far apart, so + is a slow clock.
export const ACCURACY_EXPLAINED = 'How far the clock runs slow (+) or fast (−) against that tempo, in parts per million.';
export const USE_A_POINT = 'Use a point, e.g. 120.5';

/**
 * The number a number field read → BPM rounded to one decimal, null for an empty field (unknown), or undefined when
 * it is out of range. Reading the field's number, not its text, accepts every spelling the browser does ("1e2", "120.50").
 */
export function deviceBpm(value: number): number | null | undefined {
  if (Number.isNaN(value)) return null;
  const bpm = Math.round(value * 10) / 10;
  return bpm >= DEVICE_BPM_MIN && bpm <= DEVICE_BPM_MAX ? bpm : undefined;
}

/**
 * "Tempo set on the device" field. Built once and kept out of the per-snapshot rebuild, so focus and half-typed text
 * survive the 10 snapshots a second.
 */
function deviceTempoField() {
  let env: CardEnv | null = null;
  /** The option value last written into the field; the field follows the option only when that changes. */
  let shown: number | null | undefined;
  const id = `device-bpm-${Math.random().toString(36).slice(2, 8)}`;
  const input = h('input', {
    type: 'number',
    id,
    class: 'device-bpm num',
    min: String(DEVICE_BPM_MIN),
    max: String(DEVICE_BPM_MAX),
    step: '0.1',
    inputmode: 'decimal',
    'aria-describedby': `${id}-help ${id}-msg`,
  }) as HTMLInputElement;
  const msg = h('p', { id: `${id}-msg`, class: 'sub warnword', role: 'status' });
  const show = (bpm: number | null) => {
    shown = bpm;
    input.value = bpm === null ? '' : String(bpm);
    msg.textContent = '';
    input.removeAttribute('aria-invalid');
  };
  const commit = () => {
    // A number field reports text it cannot read ("120,5") as empty; that is a typo, not "unknown".
    const bad = input.validity.badInput;
    const bpm = bad ? undefined : deviceBpm(input.valueAsNumber);
    if (bpm === undefined) {
      msg.textContent = bad ? USE_A_POINT : `Enter a tempo from ${DEVICE_BPM_MIN} to ${DEVICE_BPM_MAX} BPM, or leave it empty.`;
      input.setAttribute('aria-invalid', 'true');
      return;
    }
    msg.textContent = '';
    input.removeAttribute('aria-invalid');
    shown = bpm;
    // Show the rounded tempo that is used, so the field never differs from it (120.25 is used as 120.3).
    if (bpm !== null) input.value = String(bpm);
    env?.setNominalBpm(bpm);
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Escape drops the edit and hands focus back to the card, so the shared keys work again at once.
    e.preventDefault();
    e.stopPropagation();
    show(shown ?? null);
    const card = input.closest<HTMLElement>('.card');
    if (card) card.focus();
    else input.blur();
  });
  const el = h(
    'div',
    { class: 'device-tempo' },
    h('label', { for: id, class: 'sub' }, 'Tempo set on the device (BPM)'),
    input,
    h('p', { id: `${id}-help`, class: 'sub dim' }, 'Accuracy compares the clock with this tempo. Leave it empty if you don’t know it.'),
    msg,
  );
  return {
    el,
    sync(e: CardEnv) {
      env = e;
      if (e.nominalBpm !== shown && document.activeElement !== input) show(e.nominalBpm);
    },
  };
}

export const tempoCard: CardModule = {
  id: 'tempo',
  title: 'Tempo',
  explain: 'How fast is it, and how steady?',
  min: { w: 3, h: 3 },
  max: { w: 6, h: 4 },
  views: [{ id: 'spark', label: 'Sparkline', options: [['tempo', 'Tempo'], ['jitter', 'Clock jitter']], initial: 'tempo' }],
  create() {
    const view = h('div', { class: 'tempo-view' });
    const field = deviceTempoField();
    const el = h('div', { class: 'card-body tempo' }, view, field.el);
    const render = memo(
      (d, views, env) => {
        const el = view;
        view.replaceChildren();
        field.el.hidden = d.source !== 'clock';
        if (d.bpm === null) {
          el.append(h('div', { class: 'big num dim' }, '–'), waiting(env.live ? 'Listening… tempo appears after a few beats.' : env.idle));
          return;
        }
        const src =
          d.source === 'clock'
            ? `from MIDI clock${d.clockPort ? ` (${env.portName(d.clockPort)})` : ''}`
            : 'estimated from the notes (no clock)';
        el.append(
          h('div', { class: `big ${sureClass(d.confidence)}` }, h('span', { class: 'num' }, fixed(d.bpm, 1)), h('span', { class: 'unit' }, ' BPM')),
          h('p', { class: 'sub', title: d.source === 'clock' ? 'Tempo measured from the 24 clock pulses per beat your device sends.' : 'No MIDI clock arrives, so the tempo is estimated from note onsets and may be off.' }, src),
        );
        const jitterView = views.spark === 'jitter';
        const pts = jitterView ? d.jitterHistory.map((p) => ({ x: p.t, y: p.ms })) : d.history.map((p) => ({ x: p.t, y: p.bpm }));
        const label = jitterView ? 'Clock jitter over time, in milliseconds' : 'Tempo over time, in BPM';
        const line = sparkline(pts, label, { zero: jitterView });
        if (line) {
          const last = pts.slice(-8);
          el.append(
            line,
            srTable(label, ['Time (s)', jitterView ? 'Jitter (ms)' : 'BPM'], last.map((p) => [((p.x - pts[0].x) / 1000).toFixed(1), p.y.toFixed(jitterView ? 2 : 1)])),
          );
        } else el.append(h('p', { class: 'sub dim' }, jitterView ? 'No clock jitter to show (no clock).' : 'Sparkline after a few beats.'));
        if (d.source === 'clock') {
          el.append(
            h(
              'p',
              { class: 'sub', title: `${d.tempoJudged ? 'Clock stability: the worse of clock jitter and tempo accuracy.' : 'Clock stability: clock jitter only; tempo accuracy needs the tempo set on the device.'} ${d.stability ? VERDICT_EXPLANATIONS[d.stability.verdict] : ''}` },
              'Clock ',
              h('strong', {}, verdictWord(d.stability)),
              d.jitterMs !== null ? h('span', { class: 'num dim' }, ` · jitter ${fixed(d.jitterMs, 2)} ms`) : '',
            ),
            d.tempoPpm !== null
              ? h(
                  'p',
                  { class: 'sub accuracy', title: d.accuracy ? VERDICT_EXPLANATIONS[d.accuracy.verdict] : '' },
                  'Accuracy ',
                  h('strong', {}, verdictWord(d.accuracy)),
                  h('span', { class: 'num dim' }, ` · ${d.tempoPpm > 0 ? '+' : ''}${fixed(d.tempoPpm, 0)} ppm`),
                )
              : h('p', { class: 'sub dim accuracy' }, ACCURACY_NEEDS_TEMPO),
            d.tempoPpm !== null ? h('p', { class: 'sub dim accuracy-why' }, ACCURACY_EXPLAINED) : '',
          );
        }
      },
      (s: Snapshot) => ({
        bpm: s.tempo.bpm,
        source: s.tempo.source,
        confidence: s.tempo.confidence,
        history: s.tempo.history.slice(-64),
        jitterHistory: s.clock.jitterHistory.slice(-64),
        clockPort: s.clock.port,
        stability: s.clock.stability,
        jitterMs: s.clock.jitterMs,
        tempoJudged: s.clock.tempoAccuracy !== null,
        accuracy: s.clock.tempoAccuracy,
        tempoPpm: s.clock.tempoPpm === null ? null : Math.round(s.clock.tempoPpm),
      }),
    );
    const update: typeof render = (snap, views, env) => {
      field.sync(env);
      render(snap, views, env);
    };
    return { el, update };
  },
};
