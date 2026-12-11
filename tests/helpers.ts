import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';
import { importMidiFile, type RawRecording } from '@miditools/core';
import { createEngraver, defaultChannel, defaultSettings, transcribe, type Engraver, type TranscriptionSettings } from '@miditools/notation';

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
