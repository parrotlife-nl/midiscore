import { allNotesOff, currentAccess, getAccess, isProbeOn, listen, NOTE_OFF, NOTE_ON, requireLoopback, selectedPair, settle } from '../midi';
import { fractionReport, jitter, matchToSchedule, stepReport, summarize, fractionStep } from '../stats';
import { fmtMs, type Check } from '../types';

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

export const inputTimestamps: Check = {
  id: 'inputTimestamps',
  num: '3',
  title: 'MIDI input timestamps',
  about: 'How precise the arrival times of incoming notes are, and how long a note takes to go out and come back through the cable.',
  needs: 'loopback',
  choices: [
    { label: '500 notes (about 10 s)', value: 500 },
    { label: 'Quick: 100 notes', value: 100 },
  ],
  async run(ctx) {
    const pair = selectedPair(currentAccess() ?? (await getAccess(false)));
    ctx.status('Checking the loopback…');
    await requireLoopback(pair, ctx);
    await settle(ctx);
    const count = ctx.choice;
    const sent: number[] = [];
    const recv: number[] = [];
    const handlerDelay: number[] = [];
    let zeroStamps = 0;
    listen(pair.input, ctx, (e) => {
      if (!isProbeOn(e.data)) return;
      if (e.timeStamp === 0) zeroStamps++;
      recv.push(e.timeStamp);
      handlerDelay.push(performance.now() - e.timeStamp);
    });
    ctx.status('Sending notes at random intervals…');
    for (let i = 0; i < count && !ctx.stopped; i++) {
      const note = i % 2;
      sent.push(performance.now());
      pair.output.send([NOTE_ON, note, 1]);
      pair.output.send([NOTE_OFF, note, 0]);
      ctx.progress(i / count);
      await ctx.sleep(5 + Math.random() * 25);
    }
    // Late echoes still count, even after Stop.
    await wait(500);
    allNotesOff(pair.output);
    const m = matchToSchedule(sent, recv);
    const steps = stepReport(recv, true);
    const fr = fractionReport(recv);
    const lat = summarize(m.deltas);
    const data = {
      input: pair.input.name,
      output: pair.output.name,
      sent: sent.length,
      received: recv.length,
      lost: m.lost,
      duplicates: m.duplicates,
      zeroTimestamps: zeroStamps,
      timestampResolution: { stepMs: fractionStep(recv), minGapBetweenNotes: steps.minStep, commonGaps: steps.commonSteps, ...fr },
      roundTripMs: lat,
      roundTripJitter: jitter(m.deltas),
      negativeRoundTrips: m.deltas.filter((d) => d < 0).length,
      handlerDelayMs: summarize(handlerDelay),
    };
    return {
      data,
      rows: [
        { label: 'Notes sent / received', value: `${data.sent} / ${data.received}`, explain: 'Should match; fewer received means notes got lost on the way.' },
        {
          label: 'Timestamp resolution',
          value: fr.allWholeMs ? 'whole ms only' : `${fmtMs(fractionStep(recv), 4)} (${fr.distinctFractions} distinct fractions)`,
          explain: 'How finely the browser stamps incoming MIDI; whole milliseconds limit every timing measurement.',
        },
        { label: 'Round trip, median', value: fmtMs(lat.p50), explain: 'Time from sending a note to hearing it back on the input: the interface plus driver delay.' },
        { label: 'Round trip, P1 to P99', value: `${fmtMs(lat.p1)} to ${fmtMs(lat.p99)}`, explain: 'Spread of that delay; a wide spread means unsteady timing.' },
        {
          label: 'Stamp to handler',
          value: fmtMs(data.handlerDelayMs.p50),
          explain: 'How long after its timestamp the page actually saw the note; shows the timestamp is taken early, not on arrival in the page.',
        },
      ],
    };
  },
};
