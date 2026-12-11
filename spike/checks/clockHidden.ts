import { currentAccess, getAccess, listen, requireLoopback, selectedPair, settle } from '../midi';
import { analyzeIntervals, diffs, jitter, lineFit, matchToSchedule, percentile, round, summarize } from '../stats';
import { fmtMs, type Check, type RunCtx } from '../types';
import { clearOutput } from './scheduling';

const BPM = 120;
const PULSE_MS = 60000 / BPM / 24;
const LOOKAHEAD_MS = 200;
const REFILL_MS = 25;
const CLOCK = 0xf8;

// Inline source so the worker comes from a blob URL: it then inherits the page's isolation
// headers, which a separate script file under /assets/ would not have.
const WORKER_SOURCE = `let id = 0;
onmessage = (e) => {
  clearInterval(id);
  if (e.data === 'start') id = setInterval(() => postMessage(0), ${REFILL_MS});
};`;

type State = 'visible' | 'hidden';

function startTicker(mode: 'worker' | 'main', ctx: RunCtx, tick: () => void): void {
  if (mode === 'main') {
    ctx.setInterval(tick, REFILL_MS);
    return;
  }
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = tick;
  worker.postMessage('start');
  ctx.onCleanup(() => {
    worker.terminate();
    URL.revokeObjectURL(url);
  });
}

function makeClockCheck(mode: 'worker' | 'main'): Check {
  const isWorker = mode === 'worker';
  return {
    id: isWorker ? 'clockHiddenWorker' : 'clockHiddenMainThread',
    num: isWorker ? '6' : '6b',
    title: isWorker ? 'Clock send with the tab hidden (worker)' : 'Clock send with the tab hidden (main-thread timer, for comparison)',
    about: isWorker
      ? 'Sends MIDI clock at 120 BPM, refilled from a background worker, while you use other tabs: does the clock stay steady when the page is not visible?'
      : 'The same clock, refilled by an ordinary page timer that browsers slow down in hidden tabs; shows why the worker is needed.',
    needs: 'loopback',
    hint: 'Once it is running, switch to another tab (or another window) and leave this tab in the background for most of the run. Keep the computer awake. The tab title shows progress.',
    choices: [
      { label: '30 minutes', value: 30 * 60_000 },
      { label: 'Quick: 30 seconds', value: 30_000 },
    ],
    available: () => (isWorker && typeof Worker === 'undefined' ? 'No Web Workers in this browser.' : true),
    async run(ctx) {
      const pair = selectedPair(currentAccess() ?? (await getAccess(false)));
      ctx.status('Checking the loopback…');
      await requireLoopback(pair, ctx);
      await settle(ctx);

      const visibility: { t: number; state: State }[] = [{ t: performance.now(), state: document.visibilityState as State }];
      const onVis = () => visibility.push({ t: performance.now(), state: document.visibilityState as State });
      document.addEventListener('visibilitychange', onVis);
      ctx.onCleanup(() => document.removeEventListener('visibilitychange', onVis));
      const stateAt = (t: number): State => {
        let s = visibility[0].state;
        for (const v of visibility) {
          if (v.t > t) break;
          s = v.state;
        }
        return s;
      };

      const recv: number[] = [];
      listen(pair.input, ctx, (e) => {
        if (e.data && e.data[0] === CLOCK) recv.push(e.timeStamp);
      });

      const scheduled: number[] = [];
      const ticks: number[] = [];
      let late = 0;
      const start = performance.now() + LOOKAHEAD_MS;
      const end = start + ctx.choice;
      let next = 0;
      let running = true;
      const refill = () => {
        if (!running) return;
        const now = performance.now();
        ticks.push(now);
        while (start + next * PULSE_MS <= Math.min(now + LOOKAHEAD_MS, end)) {
          const t = start + next * PULSE_MS;
          // A refill that came too late still sends the overdue pulses (at once), as a real scheduler would.
          if (t < now) late++;
          pair.output.send([CLOCK], t);
          scheduled.push(t);
          next++;
        }
      };
      ctx.onCleanup(() => clearOutput(pair.output));
      startTicker(mode, ctx, refill);
      refill();

      ctx.status('Sending clock… now switch to another tab.');
      while (!ctx.stopped && performance.now() < end + 300) {
        const now = performance.now();
        ctx.progress((now - start) / (end - start), end - now);
        await ctx.sleep(1000);
      }
      running = false;
      if (ctx.stopped) {
        clearOutput(pair.output);
        const cut = performance.now();
        while (scheduled.length && scheduled[scheduled.length - 1] > cut) scheduled.pop();
      }
      visibility.push({ t: performance.now(), state: document.visibilityState as State });

      // Split by whether the page was visible when each pulse arrived.
      const split = { visible: [] as number[], hidden: [] as number[] };
      for (let i = 1; i < recv.length; i++) split[stateAt(recv[i])].push(recv[i] - recv[i - 1]);
      const tickIv = { visible: [] as number[], hidden: [] as number[] };
      const tickDiffs = diffs(ticks);
      for (let i = 0; i < tickDiffs.length; i++) tickIv[stateAt(ticks[i + 1])].push(tickDiffs[i]);
      const m = matchToSchedule(scheduled, recv);
      const dev = { visible: [] as number[], hidden: [] as number[] };
      m.matchedIndex.forEach((k, i) => dev[stateAt(scheduled[k])].push(m.deltas[i]));
      // Core spec §4.4 clock jitter: P99 of |phase residuals| after a line fit through the received pulses in
      // arrival order (pulse number → arrival time), so a steady tempo error does not count as jitter. Arrival
      // order, not nearest-slot pairing: when a throttled tab sends overdue pulses in a burst, pairing by time
      // assigns them to the wrong slots and hides the very lateness this check is for.
      const order = Array.from(recv, (_, i) => i);
      const fit = lineFit(order, recv);
      const absRes = { visible: [] as number[], hidden: [] as number[] };
      fit.residuals.forEach((r, i) => absRes[stateAt(recv[i])].push(Math.abs(r)));
      const clockJitterP99 = (s: State) => round(percentile(absRes[s], 99));
      let hiddenMs = 0;
      for (let i = 0; i + 1 < visibility.length; i++) {
        if (visibility[i].state === 'hidden') hiddenMs += visibility[i + 1].t - visibility[i].t;
      }
      const runMs = performance.now() - visibility[0].t;
      const per = (s: State) => ({
        intervals: analyzeIntervals(split[s], PULSE_MS),
        deviation: jitter(dev[s]),
        refillTickMs: summarize(tickIv[s]),
        clockJitterP99Ms: clockJitterP99(s),
      });
      const data = {
        refill: isWorker ? 'worker setInterval' : 'main-thread setInterval',
        input: pair.input.name,
        output: pair.output.name,
        bpm: BPM,
        expectedIntervalMs: round(PULSE_MS),
        runMinutes: round(runMs / 60000, 2),
        hiddenMinutes: round(hiddenMs / 60000, 2),
        visibilityChanges: visibility.length - 2,
        scheduled: scheduled.length,
        received: recv.length,
        // Counts, not pairing: every pulse sent should arrive exactly once.
        missed: Math.max(0, scheduled.length - recv.length),
        extra: Math.max(0, recv.length - scheduled.length),
        sentLate: late,
        latencyMs: summarize(m.deltas),
        fittedPulseMs: round(fit.slope),
        visible: per('visible'),
        hidden: per('hidden'),
      };
      const hid = data.hidden;
      return {
        data,
        rows: [
          {
            label: 'Time hidden',
            value: `${data.hiddenMinutes} of ${data.runMinutes} min`,
            explain: 'How long the tab was in the background; the hidden figures below only mean something if this is most of the run.',
          },
          { label: 'Pulses sent / received', value: `${data.scheduled} / ${data.received}`, explain: 'Clock pulses (24 per beat); missing ones make a following device slow down or stumble.' },
          {
            label: 'Interval while hidden, P1 to P99',
            value: hid.intervals.intervals.n ? `${fmtMs(hid.intervals.intervals.p1)} to ${fmtMs(hid.intervals.intervals.p99)}` : 'n/a',
            explain: `Time between pulses as received; should stay close to ${PULSE_MS.toFixed(3)} ms.`,
          },
          {
            label: 'Gaps while hidden',
            value: `${hid.intervals.gaps} (longest ${fmtMs(hid.intervals.longestGap)})`,
            explain: 'Pauses longer than two pulses: a following drum machine would audibly hiccup.',
          },
          { label: 'Jitter P99 hidden / visible', value: `${fmtMs(hid.deviation.p99)} / ${fmtMs(data.visible.deviation.p99)}`, explain: 'How far pulses land from their planned time, 99 in 100 times.' },
          {
            label: 'Clock jitter P99 hidden / visible',
            value: `${fmtMs(hid.clockJitterP99Ms)} / ${fmtMs(data.visible.clockJitterP99Ms)}`,
            explain: 'How far pulses wander from a perfectly steady clock at the measured tempo, 99 in 100 times (the Core spec definition).',
          },
          { label: 'Sent late', value: String(late), explain: 'Pulses whose refill came after they were due; above 0 means the timer was held back.' },
        ],
      };
    },
  };
}

export const clockHiddenWorker = makeClockCheck('worker');
export const clockHiddenMain = makeClockCheck('main');
