# @miditools/core

The runtime every tool shares (Core spec §3). Import only from `@miditools/core`.

## MIDI, scheduling and simulated ports

All times are milliseconds on the `performance.now()` timeline (Core spec §4.2).

### Ports (`src/midi/`)

One interface for hardware and simulated ports (Core spec §4.1). Nothing outside `src/midi/` touches Web MIDI.

```ts
const hub = new MidiHub();               // { sysex: true } only for tools that need SysEx
await hub.request();                     // hub.status: 'unsupported' | 'idle' | 'requesting' | 'denied' | 'ready'
hub.add(new DemoSequencer());            // simulated ports join the same list
hub.onStateChange((port) => render());   // plugged, unplugged, added, removed
const off = hub.input(id)?.addListener(({ data, timeStamp }) => record(timeStamp, data));
hub.output(id)?.send([0x90, 60, 100], performance.now() + 50);
```

Use several inputs and outputs at once; a voice is a port plus a channel. Recognise devices by `port.name`.

### Scheduler (`src/scheduler/`)

One scheduler for all tools. Events within the look-ahead (200 ms) go to the port with their timestamp; a worker
tick refills it, so output keeps time in a hidden tab.

```ts
const s = new Scheduler();
s.send(output, [0x90, 36, 100], t);                          // one message
s.at(t, (t, late) => synth.click(audioTimeOf(t), true));     // a callback ahead of t (audio)
s.pattern({ start, intervalMs: 500, count: 16, events: (i, t) => [{ t, output, data: [0x99, 37, 100] }] });
const clock = s.midiClock([outA, outB], { bpm: 120 });       // 24 ppq
clock.start(t); clock.setTempo(126, t2); clock.stop(t3);      // also continue(), songPosition(), run()
s.onSent((e) => reference.push(e.t));                        // scheduled times, for measurements
s.stats.late;                                                // events handed over after their time
s.stop();                                                    // nothing from now on; s.stop(t) ends at t (also from an at() callback)
```

When nothing is scheduled the worker is paused, not ended, so sparse one-off events reuse it; `s.stop()` ends it.

`stop(t)` drops everything scheduled at or after `t`. What was already handed to a port (up to the 200 ms
look-ahead) can only be recalled where the port can clear its queue: `clear()` returns false where it cannot
(Chrome has no `MIDIOutput.clear()`), and those messages still go out. Ending notes that sound at `t` and a
running MIDI clock is the caller's job: send note-offs or All Notes Off, and MIDI Stop, at `t`.

`Metronome` (count-in of 1 or 2 bars, accent on beat 1) runs on a scheduler; the caller makes the sound.

### Simulated ports (`src/simulated/`)

Same interface as hardware, deterministic with a `seed`. Delays and jitter take a `Distribution`: a number,
`{ kind: 'normal', mean, sd }`, `uniform`, `list` or `mixture` (for heavy tails).

- `DemoSequencer`: a sequencer input (Start, clock, a 4-bar pattern).
- `createClockSource({ bpm, tempoErrorPpm, jitter, driftPpmPerMinute, drop, extra })`: clock with Start/Stop.
  `drop` and `extra` take `{ probability?, pulses? }`; an extra pulse goes halfway after pulse k. `dropped` and
  `extras` list the pulse numbers; `idealTimes` the true pulse times.
- `createLoopback({ delay, loss, byteMs, queueLimitBytes })`: `{ output, input, sent, lost, overflowed }`; what is
  sent comes back, respecting send timestamps. `byteMs: DIN_BYTE_MS` (0.32) makes it a DIN cable: messages queue on
  the wire, and with `queueLimitBytes` a message sent while more bytes wait is lost (`overflowed`, apart from `lost`).
- `createSysexDevice({ rules, replyDelay })`: answers requests from a table (hex text, `??` wildcards); Identity
  Reply by default.
- `createFollower({ offset, pulsesPerNote, startResponseMs, tempoLagBeats })`: follows clock sent to its output,
  plays notes on its input. `startResponseMs`: first note no earlier than that after Start. `tempoLagBeats`: notes
  inside a beat keep the old tempo for that many beats after a tempo change.
- `createFreeRunner({ bpm, tempoErrorPpm, jitter, startAt, channel, note })`: a device on its own clock, a note every
  beat from `start(t)` (or `startAt` once someone listens); no clock input. Two drift apart by their ppm difference.

Every simulated port also takes `sysex` (default false: SysEx throws an `InvalidAccessError`, like Web MIDI without
the permission; `hub.add(port)` sets it to the hub's `sysex`) and, for inputs, `timestampGridMs` (floors delivered
timestamps, e.g. 1 for the coarse stamps some browsers give).

### Tests in virtual time

Pass one `VirtualClock` to the scheduler (`clock`, `ticks: clock.ticks()`) and to every simulated port (`clock`),
then `clock.advanceTo(t)`: minutes of MIDI run instantly and the same way every time. Measure with core's statistics
(`clockJitter`, `latencySpread`, `tempoAccuracy`, …). See `tests/clock-loopback.test.ts`.
