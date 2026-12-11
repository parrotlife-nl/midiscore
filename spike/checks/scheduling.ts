import { allNotesOff, currentAccess, getAccess, isProbeOn, listen, NOTE_OFF, NOTE_ON, requireLoopback, selectedPair, settle } from '../midi';
import { jitter, matchToSchedule, summarize } from '../stats';
import { fmtMs, type Check } from '../types';

const INTERVAL_MS = 25;
const LOOKAHEAD_MS = 200;
const REFILL_MS = 50;

/** Drops messages already queued for the future; not in every browser. */
export function clearOutput(out: MIDIOutput): void {
  (out as MIDIOutput & { clear?: () => void }).clear?.();
}

export const scheduling: Check = {
  id: 'outputScheduling',
  num: '4',
  title: 'Output scheduling jitter',
  about: 'Notes are handed to the browser about 150–200 ms early with an exact send time; this measures how close to that time they really leave and come back.',
  needs: 'loopback',
  choices: [
    { label: '2000 notes (50 s)', value: 2000 },
    { label: 'Quick: 200 notes (5 s)', value: 200 },
  ],
  async run(ctx) {
    const pair = selectedPair(currentAccess() ?? (await getAccess(false)));
    ctx.status('Checking the loopback…');
    await requireLoopback(pair, ctx);
    await settle(ctx);
    const count = ctx.choice;
    const scheduled: number[] = [];
    const leads: number[] = [];
    const recv: number[] = [];
    listen(pair.input, ctx, (e) => {
      if (isProbeOn(e.data)) recv.push(e.timeStamp);
    });
    const start = performance.now() + LOOKAHEAD_MS;
    let next = 0;
    let late = 0;
    const refill = () => {
      const now = performance.now();
      while (next < count && start + next * INTERVAL_MS <= now + LOOKAHEAD_MS) {
        const t = start + next * INTERVAL_MS;
        if (t < now) late++;
        const note = next % 2;
        pair.output.send([NOTE_ON, note, 1], t);
        pair.output.send([NOTE_OFF, note, 0], t + 5);
        scheduled.push(t);
        leads.push(t - now);
        next++;
      }
    };
    ctx.onCleanup(() => {
      clearOutput(pair.output);
      allNotesOff(pair.output);
    });
    refill();
    ctx.setInterval(refill, REFILL_MS);
    const end = start + count * INTERVAL_MS + 500;
    ctx.status('Sending scheduled notes every 25 ms…');
    while (!ctx.stopped && performance.now() < end) {
      ctx.progress((performance.now() - start) / (end - start), end - performance.now());
      await ctx.sleep(250);
    }
    if (ctx.stopped) {
      clearOutput(pair.output);
      // Only notes due before Stop could have arrived.
      const cut = performance.now();
      while (scheduled.length && scheduled[scheduled.length - 1] > cut) scheduled.pop();
    }
    allNotesOff(pair.output);
    const m = matchToSchedule(scheduled, recv);
    const j = jitter(m.deltas);
    const data = {
      input: pair.input.name,
      output: pair.output.name,
      intervalMs: INTERVAL_MS,
      lookaheadMs: LOOKAHEAD_MS,
      scheduled: scheduled.length,
      received: recv.length,
      lost: m.lost,
      duplicates: m.duplicates,
      scheduledLate: late,
      leadMs: summarize(leads),
      latencyMs: summarize(m.deltas),
      latencyMedian: j.median,
      jitterP50: j.p50,
      jitterP99: j.p99,
    };
    return {
      data,
      rows: [
        { label: 'Scheduled / received', value: `${data.scheduled} / ${data.received}`, explain: 'Lost or doubled notes would show here.' },
        { label: 'Latency, median', value: fmtMs(j.median), explain: 'Typical time from the requested send time to arrival back on the input.' },
        { label: 'Jitter P50', value: fmtMs(j.p50), explain: 'Half of all notes land at least this close to the typical latency.' },
        { label: 'Jitter P99', value: fmtMs(j.p99), explain: '99 in 100 notes land this close; this is the figure that decides how tight a clock or sequence can be.' },
        { label: 'Lost / doubled', value: `${m.lost} / ${m.duplicates}`, explain: 'Should both be 0.' },
      ],
    };
  },
};
