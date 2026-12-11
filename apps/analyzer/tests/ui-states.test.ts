// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { writeMidi } from 'midi-file';
import { verdict } from '@miditools/core';
import { emptySnapshot, fileToInputs, type Snapshot } from '../src/engine';
import { CARDS } from '../src/ui/cards';
import type { CardEnv } from '../src/ui/cards/card';
import { hasNotes, idleText, noNotesNotice, NO_NOTES_IN_FILE, NOTHING_PLAYING } from '../src/ui/states';

const env = (idle: string): CardEnv => ({ portName: (p) => p, voiceName: (v) => v, highlight: new Set(), setHighlight: () => {}, live: false, idle, setLink: () => {}, markers: [], viewing: null, openMarker: () => {} });

function render(id: string, snap: Snapshot, idle = NOTHING_PLAYING): HTMLElement {
  const card = CARDS[id];
  const body = card.create();
  const views = Object.fromEntries(card.views.map((v) => [v.id, v.initial]));
  body.update(snap, views, env(idle));
  return body.el;
}

/** A Standard MIDI File with tempo, a controller and SysEx, but no notes. */
function fileWithoutNotes(): Uint8Array {
  return new Uint8Array(
    writeMidi({
      header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
      tracks: [
        [
          { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
          { deltaTime: 0, type: 'controller', channel: 0, controllerType: 7, value: 100 },
          { deltaTime: 480, type: 'sysEx', data: [0x7e, 0x7f, 0x09, 0x01, 0xf7] },
          { deltaTime: 480, type: 'controller', channel: 0, controllerType: 10, value: 64 },
          { deltaTime: 0, meta: true, type: 'endOfTrack' },
        ],
      ],
    }),
  );
}

describe('Tempo card: clock stability explanation', () => {
  const floor = { precisionFloorMs: 0.01 };
  const jitter = verdict('clock-jitter-live', 0.05, { samples: 1000, ...floor });
  const clockSnap = (judged: boolean): Snapshot => {
    const s = emptySnapshot(10_000);
    s.tempo = { bpm: 120, source: 'clock', confidence: 1, history: [] };
    s.clock = { ...s.clock, port: 'seq', ports: ['seq'], running: true, pulses: 1000, jitterMs: 0.05, jitter, stability: jitter };
    if (judged) {
      const accuracy = verdict('tempo-accuracy-live', 20, { samples: 1000, ...floor });
      Object.assign(s.clock, { tempoPpm: 20, tempoAccuracy: accuracy, stability: accuracy });
    }
    return s;
  };
  const title = (el: HTMLElement) => [...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title')!).find((t) => t.startsWith('Clock stability'));

  test('without the device tempo it says only jitter is judged', () => {
    const t = title(render('tempo', clockSnap(false)));
    expect(t).toMatch(/^Clock stability: clock jitter only; tempo accuracy needs the tempo set on the device\./);
    expect(t).not.toMatch(/worse of/);
  });

  test('with the device tempo it says the worse of the two decides', () => {
    const t = title(render('tempo', clockSnap(true)));
    expect(t).toMatch(/^Clock stability: the worse of clock jitter and tempo accuracy\./);
  });
});

describe('a file with only tempo, controllers and SysEx', () => {
  const events = fileToInputs(fileWithoutNotes(), { clock: true, port: 'file', startMs: 0 });

  test('has MIDI events but no notes', () => {
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e) => (e.bytes[0] & 0xf0) === 0xb0)).toBe(true);
    expect(hasNotes(events)).toBe(false);
    expect(hasNotes([{ port: 'file', t: 0, bytes: [0x90, 60, 0] }])).toBe(false); // velocity 0 is a note-off
    expect(hasNotes([{ port: 'file', t: 0, bytes: [0x90, 60, 80] }])).toBe(true);
  });

  test('cards say "No notes in this file." instead of "Nothing playing yet."', () => {
    expect(idleText({ events })).toBe(NO_NOTES_IN_FILE);
    expect(idleText(null)).toBe(NOTHING_PLAYING);
    for (const id of ['tempo', 'key', 'chord', 'notes', 'timing', 'repeats']) {
      const text = render(id, emptySnapshot(0, 'all'), idleText({ events })).textContent;
      expect(text, id).toContain(NO_NOTES_IN_FILE);
      expect(text, id).not.toContain(NOTHING_PLAYING);
    }
  });

  test('the notice names the file and says why', () => {
    const text = noNotesNotice('cc-only.mid').textContent!;
    expect(text).toContain('No notes in cc-only.mid.');
    expect(text).toMatch(/no notes to analyse \(only tempo, controllers or SysEx/);
  });
});
