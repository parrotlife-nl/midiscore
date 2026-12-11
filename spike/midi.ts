// Direct Web MIDI access for the spike only; the real tools go through packages/core.
import type { RunCtx } from './types';

// Probes use channel 16, notes 0–1, velocity 1: silent on almost anything that might still be attached.
export const NOTE_ON = 0x9f;
export const NOTE_OFF = 0x8f;
export const PROBE_NOTES = [0, 1] as const;
const LOOPBACK_TIMEOUT_MS = 2000;

let plain: MIDIAccess | null = null;
let sysex: MIDIAccess | null = null;
const selection = { input: localStorage.getItem('miditools-spike-input') ?? '', output: localStorage.getItem('miditools-spike-output') ?? '' };
const listeners = new Set<() => void>();

export const hasWebMidi = (): boolean => typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;

export async function getAccess(withSysex = false): Promise<MIDIAccess> {
  if (!hasWebMidi()) throw new Error('This browser has no Web MIDI.');
  try {
    if (withSysex) {
      sysex ??= await navigator.requestMIDIAccess({ sysex: true });
      watch(sysex);
      return sysex;
    }
    plain ??= await navigator.requestMIDIAccess({ sysex: false });
    watch(plain);
    return plain;
  } catch (e) {
    // Keep the browser's own name and words for the results; add what the musician can do about it.
    const err = new Error(
      `${withSysex ? 'SysEx' : 'MIDI'} access was refused (${(e as Error).name}: ${(e as Error).message}). Allow it for this site in the browser's site settings (the icon left of the address), reload, and run this again.`,
    );
    err.name = (e as Error).name;
    throw err;
  }
}

/** The newest access object, so ports chosen once work for SysEx checks too. */
export const currentAccess = (): MIDIAccess | null => sysex ?? plain;

function watch(a: MIDIAccess): void {
  a.onstatechange = () => listeners.forEach((fn) => fn());
  listeners.forEach((fn) => fn());
}

export function onPortsChanged(fn: () => void): void {
  listeners.add(fn);
}

export interface PortInfo {
  name: string;
  manufacturer: string;
  idHash: string;
  state: string;
}

/** Short stable hash, so results never carry raw device ids. */
export function hashId(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function describePorts(a: MIDIAccess): { inputs: PortInfo[]; outputs: PortInfo[] } {
  const info = (p: MIDIPort): PortInfo => ({
    name: p.name ?? '',
    manufacturer: p.manufacturer ?? '',
    idHash: hashId(p.id),
    state: p.state,
  });
  return { inputs: [...a.inputs.values()].map(info), outputs: [...a.outputs.values()].map(info) };
}

export function getSelection(): { input: string; output: string } {
  return { ...selection };
}

export function setSelection(kind: 'input' | 'output', id: string): void {
  selection[kind] = id;
  localStorage.setItem(`miditools-spike-${kind}`, id);
}

export interface Pair {
  input: MIDIInput;
  output: MIDIOutput;
}

/** The ports picked in the loopback panel, from the given access object. */
export function selectedPair(a: MIDIAccess): Pair {
  const input = a.inputs.get(selection.input);
  const output = a.outputs.get(selection.output);
  if (a.inputs.size === 0 || a.outputs.size === 0) {
    throw new Error('No MIDI ports found. Plug in the MIDI interface, close any music software that may be using it, and reload the page.');
  }
  if (!input || !output) {
    throw new Error('Pick the MIDI input and output of your loopback cable in "Your loopback" above, then run this again.');
  }
  return { input, output };
}

/** Adds a message listener for the duration of the check. */
export function listen(input: MIDIInput, ctx: RunCtx, fn: (e: MIDIMessageEvent) => void): void {
  const handler = (e: Event) => fn(e as MIDIMessageEvent);
  input.addEventListener('midimessage', handler);
  ctx.onCleanup(() => input.removeEventListener('midimessage', handler));
}

export const isProbeOn = (d: Uint8Array | null): boolean => !!d && d.length >= 3 && d[0] === NOTE_ON && d[2] > 0;

export function allNotesOff(output: MIDIOutput): void {
  try {
    output.send([0xbf, 123, 0]);
    for (const n of PROBE_NOTES) output.send([NOTE_OFF, n, 0]);
  } catch {
    // The port may have gone away mid-check; nothing left to silence then.
  }
}

/**
 * Opens a port unless it already is. Firefox's open() on an open port never settled in the spike run, which hung
 * every check after the first; a timeout turns any such hang into a message instead.
 */
async function openPort(port: MIDIPort): Promise<void> {
  if (port.connection === 'open') return;
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(`"${port.name ?? port.id}" did not open within 2 seconds. Close other programs using it, then reload the page.`)), LOOPBACK_TIMEOUT_MS);
  });
  try {
    await Promise.race([port.open(), timeout]);
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Sends one probe and waits for it to come back. Returns the round trip in ms.
 * Throws a plain-language error when nothing arrives, which almost always means a cable or port mix-up.
 */
export async function requireLoopback(pair: Pair, ctx: RunCtx): Promise<number> {
  await openPort(pair.input);
  await openPort(pair.output);
  return new Promise<number>((resolve, reject) => {
    let sent = 0;
    const handler = (e: Event) => {
      const m = e as MIDIMessageEvent;
      if (!isProbeOn(m.data)) return;
      done();
      resolve(m.timeStamp - sent);
    };
    const timer = window.setTimeout(() => {
      done();
      reject(
        new Error(
          `No loopback detected: nothing came back on "${pair.input.name}" within 2 seconds. Check that a cable runs from the interface's MIDI Out to its MIDI In, and that you picked the input and output of that same interface.`,
        ),
      );
    }, LOOPBACK_TIMEOUT_MS);
    const done = () => {
      window.clearTimeout(timer);
      pair.input.removeEventListener('midimessage', handler);
      allNotesOff(pair.output);
    };
    ctx.onCleanup(done);
    pair.input.addEventListener('midimessage', handler);
    sent = performance.now();
    pair.output.send([NOTE_ON, 0, 1]);
  });
}

/** Lets the probe's echo and note-offs drain before a check starts measuring. */
export const settle = (ctx: RunCtx): Promise<void> => ctx.sleep(300);
