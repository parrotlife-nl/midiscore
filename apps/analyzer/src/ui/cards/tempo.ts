/** ★ Tempo: big BPM, where it comes from (clock or estimate), a stability sparkline and the clock stability verdict. */
import { VERDICT_EXPLANATIONS } from '@miditools/core';
import { h } from '@miditools/ui';
import { fixed, sparkline, srTable, sureClass, verdictWord, waiting } from '../format';
import type { Snapshot } from '../../engine';
import { memo, type CardModule } from './card';

export const tempoCard: CardModule = {
  id: 'tempo',
  title: 'Tempo',
  explain: 'How fast is it, and how steady?',
  min: { w: 3, h: 3 },
  max: { w: 6, h: 4 },
  views: [{ id: 'spark', label: 'Sparkline', options: [['tempo', 'Tempo'], ['jitter', 'Clock jitter']], initial: 'tempo' }],
  create() {
    const el = h('div', { class: 'card-body tempo' });
    const update = memo(
      (d, views, env) => {
        el.replaceChildren();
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
      }),
    );
    return { el, update };
  },
};
