import { allNotesOff, getAccess, hasWebMidi, isProbeOn, listen, NOTE_OFF, NOTE_ON, requireLoopback, selectedPair, settle, type Pair } from '../midi';
import { lineFit, percentile, round, summarize } from '../stats';
import { fmtMs, type Check } from '../types';

const SAMPLE_MS = 1000;

type AudioCtor = typeof AudioContext;

function driftReport(perf: number[], other: number[]) {
  // offset = performance.now() − audio clock; its slope over time is the drift between the two clocks.
  const minutes = perf.map((p) => (p - perf[0]) / 60000);
  const offset = perf.map((p, i) => p - other[i]);
  const fit = lineFit(minutes, offset);
  const absRes = fit.residuals.map(Math.abs);
  return {
    samples: perf.length,
    driftMsPerMinute: round(fit.slope, 4),
    offsetAtStartMs: round(fit.intercept),
    residualP99Ms: round(percentile(absRes, 99)),
    residualMaxMs: absRes.length ? round(Math.max(...absRes)) : null,
  };
}

export const audioClock: Check = {
  id: 'audioClock',
  num: '5',
  title: 'MIDI and audio clocks over time',
  about: 'Whether the sound card clock and the MIDI timeline drift apart over a long session; tools that play sound along with MIDI depend on them staying together.',
  needs: 'click',
  hint: 'Keep this tab visible. Nothing is audible: the audio runs silently. Without a loopback it still measures the audio clock.',
  choices: [
    { label: '10 minutes', value: 10 * 60_000 },
    { label: 'Quick: 30 seconds', value: 30_000 },
  ],
  available: () => ('AudioContext' in window || 'webkitAudioContext' in window ? true : 'No Web Audio in this browser.'),
  async run(ctx) {
    const Ctor: AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext: AudioCtor }).webkitAudioContext;
    const audio = new Ctor();
    // A silent oscillator keeps the audio clock running on browsers that pause an idle context.
    const gain = audio.createGain();
    gain.gain.value = 0;
    const osc = audio.createOscillator();
    osc.connect(gain).connect(audio.destination);
    osc.start();
    ctx.onCleanup(() => {
      osc.stop();
      void audio.close();
    });
    await audio.resume();

    let pair: Pair | null = null;
    let midiNote = 'not tried';
    if (hasWebMidi()) {
      try {
        pair = selectedPair(await getAccess(false));
        ctx.status('Checking the loopback…');
        await requireLoopback(pair, ctx);
        await settle(ctx);
        midiNote = 'loopback found';
      } catch (e) {
        pair = null;
        midiNote = `audio only: ${(e as Error).message}`;
      }
    } else {
      midiNote = 'audio only: no Web MIDI';
    }

    const outPerf: number[] = [];
    const outCtx: number[] = [];
    const curPerf: number[] = [];
    const curCtx: number[] = [];
    const pingAt: number[] = [];
    const pingLatency: number[] = [];
    let pending: number | null = null;
    let lostPings = 0;
    if (pair) {
      const p = pair;
      listen(p.input, ctx, (e) => {
        if (!isProbeOn(e.data) || pending === null) return;
        pingAt.push(pending);
        pingLatency.push(e.timeStamp - pending);
        pending = null;
      });
      ctx.onCleanup(() => allNotesOff(p.output));
    }
    const t0 = performance.now();
    const sample = () => {
      const ts = audio.getOutputTimestamp?.();
      // performanceTime stays 0 until the first audio has actually reached the output.
      if (ts && ts.performanceTime && ts.contextTime !== undefined) {
        outPerf.push(ts.performanceTime);
        outCtx.push(ts.contextTime * 1000);
      }
      curPerf.push(performance.now());
      curCtx.push(audio.currentTime * 1000);
      if (pair) {
        if (pending !== null) lostPings++;
        pending = performance.now();
        pair.output.send([NOTE_ON, 0, 1]);
        pair.output.send([NOTE_OFF, 0, 0]);
      }
    };
    ctx.setInterval(sample, SAMPLE_MS);
    ctx.status(pair ? 'Sampling both clocks and pinging the loopback every second…' : 'Sampling the audio clock every second…');
    const end = t0 + ctx.choice;
    while (!ctx.stopped && performance.now() < end) {
      ctx.progress((performance.now() - t0) / ctx.choice, end - performance.now());
      await ctx.sleep(500);
    }
    const out = driftReport(outPerf, outCtx);
    const cur = driftReport(curPerf, curCtx);
    const pingMinutes = pingAt.map((p) => (p - t0) / 60000);
    const trend = lineFit(pingMinutes, pingLatency);
    const data = {
      midi: midiNote,
      sampleRate: audio.sampleRate,
      baseLatencyMs: audio.baseLatency !== undefined ? round(audio.baseLatency * 1000) : null,
      outputLatencyMs: audio.outputLatency !== undefined ? round(audio.outputLatency * 1000) : null,
      getOutputTimestampSupported: typeof audio.getOutputTimestamp === 'function',
      runMinutes: round((performance.now() - t0) / 60000, 2),
      outputTimestamp: out,
      currentTime: cur,
      loopback: pair
        ? { pings: pingLatency.length, lost: lostPings, latencyMs: summarize(pingLatency), trendMsPerMinute: round(trend.slope, 4) }
        : null,
    };
    return {
      data,
      rows: [
        {
          label: 'Audio clock drift',
          value: out.driftMsPerMinute === null ? 'n/a' : `${out.driftMsPerMinute} ms per minute`,
          explain: 'How fast the sound card clock runs away from the MIDI timeline (from getOutputTimestamp); near 0 is good.',
        },
        { label: 'Wobble around the trend, P99', value: fmtMs(out.residualP99Ms), explain: 'How much the mapping jumps around from second to second.' },
        {
          label: 'Drift via currentTime',
          value: cur.driftMsPerMinute === null ? 'n/a' : `${cur.driftMsPerMinute} ms per minute`,
          explain: 'The same drift measured the coarse way, as a cross-check.',
        },
        {
          label: 'Loopback latency',
          value: data.loopback ? `${fmtMs(data.loopback.latencyMs.p50)} (trend ${data.loopback.trendMsPerMinute ?? 'n/a'} ms/min)` : 'not measured',
          explain: data.loopback ? 'Round trip through the cable over the run; a trend away from 0 means MIDI timing creeps.' : midiNote,
        },
      ],
    };
  },
};
