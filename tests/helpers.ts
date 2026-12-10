import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';
import { createEngraver, type Engraver } from '../src/engrave/engraver';
import { importMidiFile } from '../src/import/midifile';
import { transcribe } from '../src/transcribe';
import { defaultSettings, defaultChannel, type TranscriptionSettings } from '../src/model/settings';
import type { RawRecording } from '../src/model/raw';

let eng: Engraver | null = null;
export async function engraver(): Promise<Engraver> {
  if (!eng) {
    const M = await createVerovioModule();
    eng = createEngraver(new VerovioToolkit(M) as never);
  }
  return eng;
}

export function channelsOf(raw: RawRecording) {
  return [...new Set(raw.events.filter((e) => (e.bytes[0] & 0xf0) === 0x90).map((e) => e.bytes[0] & 15))].map((c) => defaultChannel(c, raw.names?.[c]));
}

export function run(raw: RawRecording, patch: Partial<TranscriptionSettings> = {}) {
  const s = { ...defaultSettings(), ...patch };
  return transcribe(raw, channelsOf(raw), s);
}
export const file = (b: Uint8Array) => importMidiFile(b);
