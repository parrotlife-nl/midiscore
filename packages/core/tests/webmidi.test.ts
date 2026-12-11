// Names the Web MIDI API: it tests the wrapper around it (tests/architecture.test.ts exempts this file).
import { afterEach, describe, expect, test, vi } from 'vitest';
import { requestWebMidi } from '../src/midi/webmidi';
import { SETTLE_MESSAGES } from '../src/midi/stamps';

type Handler = ((e: { data: Uint8Array; timeStamp: number }) => void) | null;
interface FakeInput { id: string; name: string; manufacturer: string; type: 'input'; state: string; onmidimessage: Handler }

function fakeAccess() {
  const input: FakeInput = { id: 'in', name: 'In', manufacturer: '', type: 'input', state: 'connected', onmidimessage: null };
  const access = {
    inputs: new Map<string, FakeInput>([['in', input]]),
    outputs: new Map(),
    onstatechange: null as ((e: { port: FakeInput }) => void) | null,
  };
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => access });
  return { access, input };
}

afterEach(() => vi.unstubAllGlobals());

describe('Web MIDI input', () => {
  test('stamps are corrected per port, and an unplug forgets the offset', async () => {
    const { access, input } = fakeAccess();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const midi = await requestWebMidi();
    const got: number[] = [];
    midi.input('in')!.addListener(({ timeStamp }) => got.push(timeStamp));
    const send = (early: number) => {
      now += 25;
      input.onmidimessage!({ data: new Uint8Array([0x90, 60, 100]), timeStamp: now - early });
    };
    for (let i = 0; i < SETTLE_MESSAGES; i++) send(20);
    send(20);
    expect(got.at(-1)).toBe(now);

    // Opening alone fires a statechange: the offset stays.
    access.onstatechange!({ port: input });
    send(20);
    expect(got.at(-1)).toBe(now);

    // Unplug and replug: the device may come back with another offset, so it is learnt again.
    input.state = 'disconnected';
    access.onstatechange!({ port: input });
    input.state = 'connected';
    access.onstatechange!({ port: input });
    send(20);
    expect(got.at(-1)).toBe(now - 20);
  });
});
