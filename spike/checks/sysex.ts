import { getAccess, listen, requireLoopback, selectedPair, settle } from '../midi';
import { round } from '../stats';
import type { Check, Row } from '../types';

const SIZES = [16, 256, 4096, 32768];
// MIDI cable speed: 31250 bit/s, 10 bits per byte.
const WIRE_BYTES_PER_S = 3125;

/** F0 7D (non-commercial id) … F7, with a byte pattern that shows any shift or loss. */
export function sysexMessage(size: number, seed: number): Uint8Array {
  const m = new Uint8Array(size);
  m[0] = 0xf0;
  m[1] = 0x7d;
  for (let i = 2; i < size - 1; i++) m[i] = (i * 7 + seed) & 0x7f;
  m[size - 1] = 0xf7;
  return m;
}

function firstDifference(a: Uint8Array, b: Uint8Array): number | null {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? null : n;
}

export const sysex: Check = {
  id: 'sysexLoopback',
  num: '9',
  title: 'SysEx through the loopback',
  about: 'Sends system-exclusive messages from 16 bytes to 32 KiB through the cable and checks every byte comes back intact, as the Librarian will with sound banks.',
  needs: 'sysex-loopback',
  hint: 'The browser will ask whether this site may "control and reprogram your MIDI devices" (SysEx). This page only sends test messages to your own loopback cable; please allow it. The 32 KiB message takes about 11 seconds on a MIDI cable.',
  async run(ctx) {
    let access: MIDIAccess;
    try {
      access = await getAccess(true);
    } catch (e) {
      const err = { name: (e as Error).name, message: (e as Error).message };
      return {
        data: { granted: false, error: err },
        rows: [{ label: 'SysEx permission', value: `refused: ${err.name}`, explain: err.message }],
      };
    }
    const pair = selectedPair(access);
    ctx.status('Checking the loopback…');
    await requireLoopback(pair, ctx);
    await settle(ctx);

    let buffer: number[] | null = null;
    let fragments = 0;
    let lastStamp = 0;
    let complete: ((v: { bytes: Uint8Array; fragments: number; lastStamp: number }) => void) | null = null;
    listen(pair.input, ctx, (e) => {
      const d = e.data;
      if (!d || d.length === 0 || d[0] >= 0xf8) return;
      if (d[0] === 0xf0) {
        buffer = [];
        fragments = 0;
      } else if (buffer === null) return;
      // Some systems deliver long SysEx in pieces; glue them back together.
      for (const b of d) buffer.push(b);
      fragments++;
      lastStamp = e.timeStamp;
      if (d[d.length - 1] === 0xf7) {
        const bytes = Uint8Array.from(buffer);
        buffer = null;
        complete?.({ bytes, fragments, lastStamp });
      }
    });

    const results: Record<string, unknown>[] = [];
    const rows: Row[] = [];
    for (const [k, size] of SIZES.entries()) {
      if (ctx.stopped) break;
      ctx.progress(k / SIZES.length);
      ctx.status(`Sending ${size} bytes…`);
      const msg = sysexMessage(size, k * 13);
      const timeoutMs = 2000 + (size / WIRE_BYTES_PER_S) * 2000;
      const got = new Promise<{ bytes: Uint8Array; fragments: number; lastStamp: number } | null>((resolve) => {
        complete = resolve;
        ctx.setTimeout(() => resolve(null), timeoutMs);
      });
      const t0 = performance.now();
      let sendError: { name: string; message: string } | null = null;
      try {
        pair.output.send(msg);
      } catch (e) {
        sendError = { name: (e as Error).name, message: (e as Error).message };
      }
      const r = sendError ? null : await Promise.race([got, ctx.sleep(timeoutMs).then(() => null)]);
      complete = null;
      const intact = r ? firstDifference(msg, r.bytes) === null : false;
      const seconds = r ? (r.lastStamp - t0) / 1000 : null;
      const res = {
        size,
        sendError,
        received: r ? r.bytes.length : 0,
        intact,
        firstDifferenceAt: r && !intact ? firstDifference(msg, r.bytes) : null,
        fragments: r?.fragments ?? 0,
        seconds: round(seconds),
        bytesPerSecond: seconds ? Math.round(size / seconds) : null,
      };
      results.push(res);
      rows.push({
        label: `${size >= 1024 ? `${size / 1024} KiB` : `${size} B`}`,
        value: sendError
          ? `send failed: ${sendError.name}`
          : !r
            ? 'nothing came back'
            : `${intact ? 'intact' : `damaged at byte ${res.firstDifferenceAt}`}, ${res.bytesPerSecond ?? '?'} B/s, ${res.fragments} piece(s)`,
        explain: sendError?.message ?? `A MIDI cable carries about ${WIRE_BYTES_PER_S} bytes per second; intact means every byte matched.`,
      });
      await ctx.sleep(200);
    }
    return { data: { granted: true, input: pair.input.name, output: pair.output.name, messages: results }, rows };
  },
};
