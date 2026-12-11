import { stepReport } from '../stats';
import { fmtMs, type Check } from '../types';

function sampleClock(read: () => number, maxSamples: number, maxMs: number): number[] {
  const out: number[] = [];
  const end = performance.now() + maxMs;
  while (out.length < maxSamples) {
    out.push(read());
    // Checking the deadline every sample would itself slow the loop and hide fine steps.
    if ((out.length & 1023) === 0 && performance.now() > end) break;
  }
  return out;
}

export const timers: Check = {
  id: 'timerPrecision',
  num: '1',
  title: 'Timer precision',
  about: 'How finely this browser can tell time; this sets the smallest timing difference any tool can measure.',
  needs: 'nothing',
  auto: true,
  async run() {
    const perf = stepReport(sampleClock(() => performance.now(), 200_000, 300));
    // Date.now ticks slowly, so sample it for longer to see several steps.
    const date = stepReport(sampleClock(() => Date.now(), 2_000_000, 300));
    const data = {
      crossOriginIsolated: self.crossOriginIsolated === true,
      performanceNow: perf,
      dateNow: date,
      timeOrigin: performance.timeOrigin,
    };
    return {
      data,
      rows: [
        {
          label: 'Cross-origin isolated',
          value: data.crossOriginIsolated ? 'yes' : 'no',
          explain: 'Isolated pages are allowed finer timers in most browsers.',
        },
        {
          label: 'performance.now() step',
          value: fmtMs(perf.minStep, 4),
          explain: 'Smallest tick of the master clock: the precision floor every live tool shows.',
        },
        {
          label: 'Most common step',
          value: perf.commonSteps[0] ? fmtMs(perf.commonSteps[0].step, 4) : 'n/a',
          explain: 'The step seen most often; if it is larger than the smallest, the browser adds noise on purpose.',
        },
        {
          label: 'Distinct values',
          value: `${perf.distinctValues} of ${perf.samples}`,
          explain: 'How many different readings a tight loop got; few means a coarse clock.',
        },
        {
          label: 'Date.now() step',
          value: fmtMs(date.minStep, 1),
          explain: 'The wall clock, for comparison; normally whole milliseconds.',
        },
      ],
    };
  },
};
