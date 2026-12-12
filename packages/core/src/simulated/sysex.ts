/**
 * A simulated SysEx device (Librarian, Profiles): answers requests from a table, typically loaded from fixtures, and
 * dump requests for the items it stores, as a storage recipe describes them. Without a table it answers the
 * Universal Identity Request, the common first exchange with a device.
 */
import { parseBytes } from '../midi/bytes';
import { buildStorageDump, fillStorageRequest } from '../profiles/storage';
import type { SysexStorageRecipe } from '../profiles/types';
import { simulatedId, SimulatedInput, SimulatedOutput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

type Bytes = ArrayLike<number> | string;

export interface SysexRule {
  /**
   * Which requests this rule answers: exact bytes (hex text or numbers, where `null` or "??" matches any byte), or a
   * predicate.
   */
  match: Bytes | (number | null)[] | ((request: Uint8Array) => boolean);
  /** The reply: one message, several messages, or a function of the request (return [] for no reply). */
  reply: Bytes | Bytes[] | ((request: Uint8Array) => Bytes[]);
}

/** Items a simulated device holds for one storage recipe; it answers their dump requests with packed, checksummed dumps. */
export interface SimulatedStorage {
  recipe: SysexStorageRecipe;
  /** Unpacked item data per 0-based slot (and bank). */
  items: { slot: number; bank?: number; data: ArrayLike<number> }[];
}

export interface SysexDeviceOptions extends SimulatedPortOptions {
  /** Checked in order; the first match answers. Default: an Identity Reply for `identity`. */
  rules?: SysexRule[];
  /** Identity for the default rule. */
  identity?: { manufacturer: number[]; family: number; model: number; version: number[] };
  /** SysEx device id this device answers to (0x7F, "all", always matches). Default 0x10. */
  deviceId?: number;
  /** MIDI channel 1–16, for storage recipes with {channel}. Default 1. */
  channel?: number;
  /** Stored items, answered after `rules`. */
  storage?: SimulatedStorage[];
  /** From receiving a request to the reply leaving, ms. Default 5. */
  replyDelay?: Distribution;
  /** Pause between the messages of a multi-message reply, ms. Default 0. */
  gapMs?: number;
  seed?: number;
}

export interface SysexDevice {
  /** The tool sends requests here. */
  output: SimulatedOutput;
  /** Replies arrive here. */
  input: SimulatedInput;
  /** Every request received, with its time. */
  readonly requests: { t: number; data: Uint8Array }[];
}

/** F0 7E <device> 06 01 F7. */
export const IDENTITY_REQUEST = [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7];

export function identityReply(deviceId: number, id: NonNullable<SysexDeviceOptions['identity']>): number[] {
  const two = (n: number) => [n & 0x7f, (n >> 7) & 0x7f];
  return [0xf0, 0x7e, deviceId & 0x7f, 0x06, 0x02, ...id.manufacturer, ...two(id.family), ...two(id.model), ...id.version.slice(0, 4), 0xf7];
}

function matcher(match: SysexRule['match']): (req: Uint8Array) => boolean {
  if (typeof match === 'function') return match;
  const pattern: (number | null)[] =
    typeof match === 'string'
      ? match
          .replace(/0x/gi, '')
          .trim()
          .split(/[\s,]+/)
          .map((b) => (b === '??' ? null : parseInt(b, 16)))
      : Array.from(match as ArrayLike<number | null>);
  return (req) => req.length === pattern.length && pattern.every((b, i) => b === null || b === req[i]);
}

/** One message (bytes or hex) or a list of them, as a list. */
function asList(reply: Bytes | Bytes[]): Bytes[] {
  return Array.isArray(reply) && reply.length > 0 && typeof reply[0] !== 'number' ? (reply as Bytes[]) : [reply as Bytes];
}

export function createSysexDevice(options: SysexDeviceOptions = {}): SysexDevice {
  const name = options.name ?? 'SysEx device (simulated)';
  const base = options.id ?? simulatedId('sysex');
  const deviceId = options.deviceId ?? 0x10;
  const identity = options.identity ?? { manufacturer: [0x7d], family: 1, model: 1, version: [0, 1, 0, 0] };
  const rules: SysexRule[] = options.rules ?? [
    {
      match: (r) => r.length === 6 && r[0] === 0xf0 && r[1] === 0x7e && (r[2] === 0x7f || r[2] === deviceId) && r[3] === 0x06 && r[4] === 0x01 && r[5] === 0xf7,
      reply: [identityReply(deviceId, identity)],
    },
  ];
  const compiled = rules.map((r) => ({ test: matcher(r.match), reply: r.reply }));
  const channel = options.channel ?? 1;
  for (const { recipe, items } of options.storage ?? []) {
    for (const item of items) {
      const params = { slot: item.slot, bank: item.bank, deviceId, channel };
      const request = fillStorageRequest(recipe, params);
      compiled.push({ test: matcher(request), reply: buildStorageDump(recipe, params, item.data) });
    }
  }
  const drawDelay = sampler(options.replyDelay ?? 5, seededRandom(options.seed ?? 1));
  const gap = options.gapMs ?? 0;
  const input = new SimulatedInput({ ...options, id: `${base}-in`, name });
  const requests: { t: number; data: Uint8Array }[] = [];
  let lastReply = -Infinity;
  const output = new SimulatedOutput({ ...options, id: `${base}-out`, name }, (data, t) => {
    requests.push({ t, data });
    const rule = compiled.find((r) => r.test(data));
    if (!rule) return;
    const replies = typeof rule.reply === 'function' ? rule.reply(data) : asList(rule.reply);
    let at = Math.max(t + Math.max(0, drawDelay()), lastReply);
    for (const r of replies) {
      input.emitAt(at, parseBytes(r));
      lastReply = at;
      at += gap;
    }
  });
  return { output, input, requests };
}
