/**
 * Wiring diagrams per test (Timing §5): boxes and arrows as inline SVG, plus the same connections as a text list
 * that names the chosen ports ("Timing out (port) → device MIDI in"). The list is the accessible version.
 */
import { h } from '@miditools/ui';
import type { TestId, TestSettings } from '../types';

export interface WiringPorts {
  input?: string;
  output?: string;
  inputB?: string;
}

type BoxId = 'timing' | 'device' | 'a' | 'b';

interface Box {
  id: BoxId;
  label: string;
  sub?: string;
  x: number;
  y: number;
  /** Height, when not the standard BH. */
  ht?: number;
}

interface Arrow {
  from: BoxId;
  to: BoxId;
  /** Short label on the arrow. */
  label: string;
  /** The full line in the list below. */
  text: string;
}

const W = 520;
const BW = 180;
const BH = 52;

const port = (name: string | undefined, what: string) => (name ? `Timing ${what} (${name})` : `Timing ${what} (choose a port)`);

function layout(test: TestId, s: TestSettings, p: WiringPorts): { boxes: Box[]; arrows: Arrow[]; height: number } {
  const timing: Box = { id: 'timing', label: 'Timing', sub: 'this browser', x: 0, y: 0 };
  const out = port(p.output, 'out');
  const inp = port(p.input, 'in');
  switch (test) {
    case 'self-test':
    case 'own-clock':
    case 'round-trip': {
      const cable = test === 'round-trip' ? 'Loopback or MIDI thru' : 'Loopback cable';
      return {
        height: BH + 40,
        boxes: [timing, { id: 'device', label: cable, sub: 'MIDI out → MIDI in', x: W - BW, y: 0 }],
        arrows: [
          { from: 'timing', to: 'device', label: test === 'own-clock' ? 'clock' : 'notes', text: `${out} → cable or device MIDI in` },
          { from: 'device', to: 'timing', label: 'back', text: `Cable or device MIDI out → ${inp}` },
        ],
      };
    }
    case 'clock-stability':
      return {
        height: BH + 40,
        boxes: [timing, { id: 'device', label: 'Device', sub: 'clock master, transport running', x: W - BW, y: 0 }],
        arrows: [{ from: 'device', to: 'timing', label: 'clock', text: `Device MIDI out → ${inp}` }],
      };
    case 'clock-follow':
      return {
        height: BH + 40,
        boxes: [timing, { id: 'device', label: 'Device', sub: 'follows external clock', x: W - BW, y: 0 }],
        arrows: [
          { from: 'timing', to: 'device', label: 'clock + Start', text: `${out} → device MIDI in` },
          { from: 'device', to: 'timing', label: `note every ${s.noteEvery === 'beat' ? 'beat' : '16th'}`, text: `Device MIDI out → ${inp}` },
        ],
      };
    case 'drift': {
      const mode = s.driftClock ?? 'timing';
      const split = s.driftSplit ?? 'ports';
      const inB = split === 'ports' ? port(p.inputB, 'in B') : `${inp}, on another channel through a merge`;
      const a: Box = { id: 'a', label: 'Device A', sub: mode === 'device-a' ? 'clock master' : mode === 'free-run' ? 'internal clock' : 'follows clock', x: W - BW, y: 0 };
      const b: Box = { id: 'b', label: 'Device B', sub: mode === 'free-run' ? 'internal clock' : 'follows clock', x: W - BW, y: BH + 40 };
      // Timing spans both rows so each device gets its own straight arrows.
      const timingTall: Box = { ...timing, ht: 2 * BH + 40 };
      const arrows: Arrow[] = [];
      if (mode === 'timing') {
        arrows.push({ from: 'timing', to: 'a', label: 'clock', text: `${out} → device A MIDI in` });
        arrows.push({ from: 'timing', to: 'b', label: 'clock', text: `${out} → device B MIDI in (through a thru box or A's MIDI thru)` });
      } else if (mode === 'device-a') {
        arrows.push({ from: 'a', to: 'b', label: 'clock', text: 'Device A MIDI out (clock) → device B MIDI in' });
      }
      arrows.push({ from: 'a', to: 'timing', label: 'beats', text: `Device A MIDI out → ${inp}` });
      arrows.push({ from: 'b', to: 'timing', label: 'beats', text: `Device B MIDI out → ${inB}` });
      return { height: 2 * BH + 40 + 40, boxes: [timingTall, a, b], arrows };
    }
  }
}

const NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

export function wiringDiagram(test: TestId, settings: TestSettings, ports: WiringPorts): HTMLElement {
  const { boxes, arrows, height } = layout(test, settings, ports);
  const top = 20;
  const root = svg('svg', { viewBox: `0 0 ${W} ${height + top}`, class: 'wiring-svg', role: 'img', 'aria-hidden': 'true' });
  const defs = svg('defs', {});
  const marker = svg('marker', { id: 'wiring-head', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' });
  marker.append(svg('path', { d: 'M0 0L8 4L0 8z', class: 'wiring-head' }));
  defs.append(marker);
  root.append(defs);

  const byId = new Map(boxes.map((b) => [b.id, { ...b, y: b.y + top }]));
  for (const b of byId.values()) {
    const bh = b.ht ?? BH;
    const ty = b.y + (bh - BH) / 2;
    root.append(svg('rect', { x: b.x + 0.5, y: b.y + 0.5, width: BW - 1, height: bh - 1, rx: 3, class: 'wiring-box' }));
    root.append(svg('text', { x: b.x + BW / 2, y: ty + 22, class: 'wiring-label' }, b.label));
    if (b.sub) root.append(svg('text', { x: b.x + BW / 2, y: ty + 40, class: 'wiring-sub' }, b.sub));
  }

  // Two arrows between the same pair run side by side, one each way.
  for (const a of arrows) {
    const f = byId.get(a.from)!;
    const t = byId.get(a.to)!;
    const pair = arrows.some((o) => o.from === a.to && o.to === a.from);
    const fc = { x: f.x + BW / 2, y: f.y + (f.ht ?? BH) / 2 };
    const tc = { x: t.x + BW / 2, y: t.y + (t.ht ?? BH) / 2 };
    let x1: number, y1: number, x2: number, y2: number;
    if (Math.abs(fc.x - tc.x) < 1) {
      // Vertical (device A → device B).
      x1 = x2 = fc.x;
      y1 = Math.min(fc.y, tc.y) === fc.y ? f.y + BH : f.y;
      y2 = y1 === f.y + BH ? t.y : t.y + BH;
    } else {
      x1 = fc.x < tc.x ? f.x + BW : f.x;
      x2 = fc.x < tc.x ? t.x : t.x + BW;
      // Arrows run level with the device box (Timing may be taller and span several devices).
      const shift = pair ? (a.from === 'timing' ? -10 : 10) : 0;
      const level = (a.from === 'timing' ? tc.y : fc.y) + shift;
      y1 = y2 = level;
    }
    root.append(svg('line', { x1, y1, x2, y2, class: 'wiring-line', 'marker-end': 'url(#wiring-head)' }));
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const vertical = x1 === x2;
    const above = !pair || a.from === 'timing';
    root.append(
      svg('text', { x: vertical ? mx + 8 : mx, y: vertical ? my + 4 : above ? my - 6 : my + 16, class: vertical ? 'wiring-arrow-label start' : 'wiring-arrow-label' }, a.label),
    );
  }

  return h(
    'figure',
    { class: 'wiring' },
    root,
    h('figcaption', {}, h('ol', { class: 'wiring-list' }, ...arrows.map((a) => h('li', {}, a.text)))),
  );
}
