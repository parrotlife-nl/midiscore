/**
 * Two voices per staff (Score proposal §9, hand-played polyphony): which notes of one staff form the upper line
 * (voices[0]) and which the lower line (voices[1]).
 */

export interface VoiceOnsetIn {
  /** Quantized onset tick. */
  at: number;
  /** Raw (unswung) on and off ticks; their difference is how long the note was held. */
  notes: { pitch: number; on: number; off: number }[];
}

/** Ends or overlaps up to a sixteenth apart count as together: a played chord never releases exactly at once. */
const TOGETHER = 120;

/**
 * Assigns every note a voice: 0 = upper, 1 = lower. Returns one array per onset, parallel to its notes.
 *
 * The cue is notes that sound at the same time but do not start and end together:
 * - an onset whose notes end at different times splits: the group holding the highest note goes up, the rest down;
 * - notes that start and end together stay one chord in one voice: the voice that is not still sounding, or, when
 *   both are free, the line nearest in pitch if the lower line already played in this bar, else the upper voice;
 * - a note never goes into the free voice on the wrong side of the one still sounding (above the held upper note
 *   or below the held lower one); it then joins the sounding voice, which the length rule cuts as with one voice.
 * A staff with a single line therefore stays entirely in the upper voice.
 */
export function assignVoices(onsets: VoiceOnsetIn[], barStartOf: (tick: number) => number): (0 | 1)[][] {
  const line = [
    { end: -Infinity, pitch: NaN },
    { end: -Infinity, pitch: NaN },
  ];
  const mean = (ps: number[]) => ps.reduce((s, p) => s + p, 0) / ps.length;
  return onsets.map((o) => {
    const ends = o.notes.map((n) => o.at + n.off - n.on);
    const order = o.notes.map((_, i) => i).sort((a, b) => ends[a] - ends[b]);
    // Cluster notes by end time; the cluster holding the highest note is the upper group.
    const cluster = new Array<number>(o.notes.length).fill(0);
    let c = 0;
    order.forEach((i, k) => {
      if (k > 0 && ends[i] - ends[order[k - 1]] > TOGETHER) c++;
      cluster[i] = c;
    });
    const top = o.notes.reduce((b, n, i) => (n.pitch > o.notes[b].pitch ? i : b), 0);
    let voice: (0 | 1)[];
    if (c > 0) voice = cluster.map((k) => (k === cluster[top] ? 0 : 1));
    else {
      const p = mean(o.notes.map((n) => n.pitch));
      const busy = line.map((l) => l.end - o.at > TOGETHER);
      let v: 0 | 1;
      if (busy[0] && !busy[1]) v = p > line[0].pitch ? 0 : 1;
      else if (busy[1] && !busy[0]) v = p < line[1].pitch ? 1 : 0;
      else if (!busy[0] && line[1].end > barStartOf(o.at)) v = Math.abs(p - line[1].pitch) < Math.abs(p - line[0].pitch) ? 1 : 0;
      else if (busy[0]) v = Math.abs(p - line[1].pitch) < Math.abs(p - line[0].pitch) ? 1 : 0;
      else v = 0;
      voice = o.notes.map(() => v);
    }
    for (const v of [0, 1] as const) {
      const idx = o.notes.map((_, i) => i).filter((i) => voice[i] === v);
      if (!idx.length) continue;
      line[v] = { end: Math.max(...idx.map((i) => ends[i])), pitch: mean(idx.map((i) => o.notes[i].pitch)) };
    }
    return voice;
  });
}
