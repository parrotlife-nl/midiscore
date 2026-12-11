import { frameAnalysis } from '../stats';
import { fmtMs, type Check } from '../types';

const NOTES = 200;
const WIDTH = 640;
const HEIGHT = 240;

export const fallingNotes: Check = {
  id: 'fallingNotes',
  num: '10',
  title: 'Falling notes at 60 fps',
  about: 'Animates 200 falling notes for 10 seconds, like Practice will, and counts frames the browser failed to draw on time.',
  needs: 'nothing',
  hint: 'Keep this tab visible and leave the mouse still while it runs.',
  choices: [
    { label: '10 seconds', value: 10_000 },
    { label: 'Quick: 3 seconds', value: 3_000 },
  ],
  async run(ctx) {
    const canvas = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    canvas.width = WIDTH * dpr;
    canvas.height = HEIGHT * dpr;
    canvas.style.width = `${WIDTH}px`;
    canvas.style.height = `${HEIGHT}px`;
    canvas.className = 'spike-canvas';
    ctx.area.replaceChildren(canvas);
    ctx.onCleanup(() => canvas.remove());
    const g = canvas.getContext('2d');
    if (!g) throw new Error('This browser could not create a 2D canvas.');
    g.scale(dpr, dpr);
    const style = getComputedStyle(document.documentElement);
    const bg = style.getPropertyValue('--frame-0').trim() || '#17181a';
    const fg = style.getPropertyValue('--text').trim() || '#e6e7e9';
    const notes = Array.from({ length: NOTES }, (_, i) => ({
      x: ((i * 37) % 88) * (WIDTH / 88),
      y: -Math.random() * HEIGHT * 2,
      len: 8 + Math.random() * 40,
      speed: 60 + Math.random() * 120,
    }));
    const stamps: number[] = [];
    const total = ctx.choice;
    await new Promise<void>((resolve) => {
      let raf = 0;
      let first = 0;
      let prev = 0;
      const frame = (t: number) => {
        if (!first) first = prev = t;
        stamps.push(t);
        const dt = (t - prev) / 1000;
        prev = t;
        g.fillStyle = bg;
        g.fillRect(0, 0, WIDTH, HEIGHT);
        g.fillStyle = fg;
        for (const n of notes) {
          n.y += n.speed * dt;
          if (n.y > HEIGHT) n.y = -n.len;
          g.fillRect(n.x, n.y, WIDTH / 88 - 1, n.len);
        }
        ctx.progress((t - first) / total, total - (t - first));
        if (ctx.stopped || t - first >= total) resolve();
        else raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
      ctx.onCleanup(() => {
        cancelAnimationFrame(raf);
        resolve();
      });
    });
    const f = frameAnalysis(stamps);
    const data = { notes: NOTES, devicePixelRatio: dpr, visibility: document.visibilityState, ...f };
    return {
      data,
      rows: [
        { label: 'Screen refresh', value: f.refreshHz ? `${f.refreshHz} Hz` : 'n/a', explain: 'Detected from the shortest regular time between frames.' },
        { label: 'Frame time, median / P99', value: `${fmtMs(f.intervals.p50, 2)} / ${fmtMs(f.intervals.p99, 2)}`, explain: 'Time between drawn frames; P99 close to the median means smooth motion.' },
        { label: 'Late frames', value: `${f.dropped} of ${f.frames}`, explain: 'Frames that came more than 1.5 refresh periods after the previous one: visible stutter.' },
        { label: 'Frames skipped', value: String(f.missedFrames), explain: 'Screen refreshes that showed no new picture.' },
      ],
    };
  },
};
