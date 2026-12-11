/**
 * Coarse input timestamps (Timing §7, §16): some browsers and OSes stamp MIDI input on a 1 ms grid. This wraps an
 * input so its timestamps are floored to `gridMs`, the way such a stack truncates them.
 */
import type { MidiInputPort, MidiMessageListener } from './types';

export function coarseInput(input: MidiInputPort, gridMs: number, options: { id?: string; name?: string } = {}): MidiInputPort {
  if (!(gridMs > 0)) throw new RangeError(`coarseInput: gridMs must be > 0 (got ${gridMs})`);
  // Small epsilon so a time already on the grid is not floored to the step below by float error.
  const quantize = (t: number) => Math.floor(t / gridMs + 1e-9) * gridMs;
  return {
    id: options.id ?? `${input.id}-coarse`,
    name: options.name ?? input.name,
    manufacturer: input.manufacturer,
    kind: input.kind,
    direction: 'input',
    get state() {
      return input.state;
    },
    addListener(fn: MidiMessageListener) {
      return input.addListener((msg) => fn({ data: msg.data, timeStamp: quantize(msg.timeStamp) }));
    },
  };
}
