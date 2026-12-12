import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, file, run } from '../../../tests/helpers';
import { defaultSettings, eventText, perform, summarize, transcribe, type NoteEvent, type ScoreModel } from '@miditools/notation';
import * as C from '../src/editor/commands';

const bar = (s: ScoreModel, pi = 0, mi = 0) => summarize(s).split('\n').filter((l) => /^\s+\d+\|/.test(l))[mi + pi * s.measures.length].replace(/^\s+\d+\|\s*/, '');
const melody = () => run(file(F.smf([60, 62, 64, 65].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 })))), { key: { fifths: 0, mode: 'major' } }).score;
const ev = (s: ScoreModel, i: number, mi = 0) => s.parts[0].staves[0].measures[mi].voices[0].events[i];

describe('editing (§5.5)', () => {
  test('pitch up a semitone, octave, respell, undo/redo', () => {
    const s0 = melody();
    const h = new C.History(s0);
    h.apply(C.changePitch(h.current, ev(h.current, 0).id, 1));
    expect(bar(h.current)).toBe('C#4:4 D4:4 E4:4 F4:4');
    h.apply(C.respellNote(h.current, ev(h.current, 0).id));
    expect(bar(h.current)).toBe('Db4:4 D4:4 E4:4 F4:4');
    h.apply(C.changePitch(h.current, ev(h.current, 3).id, 12));
    expect(bar(h.current)).toBe('Db4:4 D4:4 E4:4 F5:4');
    h.undo();
    h.undo();
    expect(bar(h.current)).toBe('C#4:4 D4:4 E4:4 F4:4');
    h.redo();
    expect(bar(h.current)).toBe('Db4:4 D4:4 E4:4 F4:4');
    expect(h.current.measures[0].edited).toBe(true);
    expect(s0.measures[0].edited).toBeUndefined();
  });
  test('delete makes a rest; enter a note on a rest', () => {
    const m0 = melody();
    let s = C.deleteNote(m0, ev(m0, 1).id);
    expect(bar(s)).toBe('C4:4 r4 E4:4 F4:4');
    s = C.enterNote(s, ev(s, 1).id);
    expect(bar(s)).toBe('C4:4 C4:4 E4:4 F4:4');
  });
  test('longer duration takes time from the next events; shorter leaves a rest', () => {
    const m0 = melody();
    let s = C.setDuration(m0, ev(m0, 0).id, 2);
    expect(bar(s)).toBe('C4:2 E4:4 F4:4');
    s = C.setDuration(s, ev(s, 0).id, 8);
    expect(bar(s)).toBe('C4:8 r8 r4 E4:4 F4:4');
    s = C.toggleDot(s, ev(s, 0).id);
    expect(bar(s)).toBe('C4:8. r16 r4 E4:4 F4:4');
    expect(C.setDuration(s, ev(s, 3).id, 1)).toBe(s); // does not fit
  });
  test('tie, accent, staccato, ghost', () => {
    const m0 = melody();
    let s = C.toggleTie(m0, ev(m0, 0).id);
    s = C.toggleMark(s, ev(s, 1).id, 'accent');
    s = C.toggleMark(s, ev(s, 2).id, 'staccato');
    expect(bar(s)).toBe('C4~:4 D4:4> E4:4. F4:4');
    const d = run(file(F.drumLoop())).score;
    const g = C.toggleGhost(d, d.parts[0].staves[0].measures[0].voices[0].events[1].id);
    expect(eventText(g.parts[0].staves[0].measures[0].voices[0].events[1])).toBe('G5x():8');
  });
  test('key override respells; clef override', () => {
    const s = run(file(F.smf([61, 63, 66].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 })))), { key: { fifths: 2, mode: 'major' } }).score;
    expect(bar(s)).toBe('C#4:4 D#4:4 F#4:4 r4');
    const k = C.setKey(s, { fifths: -5, mode: 'major' });
    expect(bar(k)).toBe('Db4:4 Eb4:4 Gb4:4 r4');
    expect(C.setClef(k, k.parts[0].id, 0, 'bass').parts[0].staves[0].clefs[0].clef).toBe('bass');
  });
  test('key changes: from a bar to the next change; picking the key before removes it', () => {
    // Three bars of C#/Db; the opening key is D major, so bar 1 reads C#.
    const s = run(file(F.smf(Array.from({ length: 12 }, (_, i) => ({ ch: 0, p: 61, on: i * 480, len: 470 })))), { key: { fifths: 2, mode: 'major' } }).score;
    const bars = (x: ScoreModel) => [0, 1, 2].map((mi) => bar(x, 0, mi).split(' ')[0]);
    const D = { fifths: 2, mode: 'major' } as const;
    const Db = { fifths: -5, mode: 'major' } as const;
    expect(bars(s)).toEqual(['C#4:4', 'C#4:4', 'C#4:4']);
    const k1 = C.setKey(s, Db, 1);
    expect(k1.measures[1].key).toEqual(Db);
    expect(bars(k1)).toEqual(['C#4:4', 'Db4:4', 'Db4:4']);
    const k2 = C.setKey(k1, D, 2);
    expect(bars(k2)).toEqual(['C#4:4', 'Db4:4', 'C#4:4']);
    expect(C.keyAt(k2, 2)).toEqual(D);
    // The opening key leaves later changes alone.
    const k3 = C.setKey(k2, { fifths: 0, mode: 'major' }, 0);
    expect([k3.measures[1].key, k3.measures[2].key]).toEqual([Db, D]);
    expect(bars(k3).slice(1)).toEqual(['Db4:4', 'C#4:4']);
    // Back to D at bar 2: that change goes, and bar 3's change to D is now redundant.
    const k4 = C.setKey(k2, D, 1);
    expect([k4.measures[1].key, k4.measures[2].key]).toEqual([undefined, undefined]);
    expect(bars(k4)).toEqual(['C#4:4', 'C#4:4', 'C#4:4']);
  });
  test('key changes count as edits, survive re-transcription and keep a tied note under one name', () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({ ch: 0, p: 61, on: i * 480, len: 470 }));
    // The last note of bar 1 is tied into bar 2.
    notes[3] = { ch: 0, p: 61, on: 1440, len: 950 };
    notes.splice(4, 1);
    const s = run(file(F.smf(notes)), { key: { fifths: 2, mode: 'major' } }).score;
    expect(bar(s, 0, 0)).toMatch(/C#4~:4$/);
    const Db = { fifths: -5, mode: 'major' } as const;
    const k = C.setKey(s, Db, 1);
    expect(k.measures[1].edited).toBe(true);
    const b2 = bar(k, 0, 1).split(' ');
    expect(b2[0]).toBe('C#4:4');
    expect(b2[1]).toBe('Db4:4');
    // A full re-transcription that overwrites edited bars still keeps the user's key change and spells under it.
    const merged = C.mergeRetranscribed(k, s, 0, 2, true);
    expect(merged.measures[1].key).toEqual(Db);
    expect(bar(merged, 0, 2).split(' ')[0]).toBe('Db4:4');
  });
  test('tempo changes: set at a bar, removed by the tempo before, kept by re-transcription', () => {
    const s = run(file(F.smf(Array.from({ length: 12 }, (_, i) => ({ ch: 0, p: 60, on: i * 480, len: 470 }))))).score;
    const base = s.measures[0].tempo!;
    expect(base).toBeGreaterThan(0);
    expect(C.tempoAt(s, 2)).toBe(base);
    const t1 = C.setTempo(s, 80, 1) as ScoreModel;
    expect([t1.measures[1].tempo, t1.measures[1].edited, C.tempoAt(t1, 2)]).toEqual([80, true, 80]);
    expect(perform(t1).tempo.map((t) => t.bpm)).toEqual([base, 80]);
    const t2 = C.setTempo(t1, base, 2) as ScoreModel;
    expect(C.tempoAt(t2, 2)).toBe(base);
    // Back to the opening tempo at bar 2: that change goes, and bar 3's change to it is now redundant.
    const t3 = C.setTempo(t2, base, 1) as ScoreModel;
    expect([t3.measures[1].tempo, t3.measures[2].tempo]).toEqual([undefined, undefined]);
    // A clock tempo isn't round; the marking's 0.1 is what counts.
    const odd = C.clone(t1);
    odd.measures[0].tempo = 119.9997;
    expect((C.setTempo(odd, 120, 1) as ScoreModel).measures[1].tempo).toBeUndefined();
    expect(C.setTempo(s, 80, 0)).toMatch(/bar 2/);
    expect(C.setTempo(s, 5, 1)).toMatch(/between 20 and 400/);
    // Re-transcribing every bar, edited ones too, keeps the user's tempo change.
    expect(C.mergeRetranscribed(t1, s, 0, 2, true).measures[1].tempo).toBe(80);
  });
  test('two voices: select, navigate, edit, move between voices', () => {
    // Bar 1: a held whole-note C4 under moving quarters E4 F4 G4 A4 (two lines); bar 2: one line of quarters.
    const raw = file(F.smf([
      { ch: 0, p: 60, on: 0, len: 1900 },
      ...[64, 65, 67, 69].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 })),
      ...[72, 71, 69, 67].map((p, i) => ({ ch: 0, p, on: 1920 + i * 480, len: 470 })),
    ]));
    const s = transcribe(raw, channelsOf(raw).map((c) => ({ ...c, twoVoices: true })), { ...defaultSettings(), key: { fifths: 0, mode: 'major' } }).score;
    expect(bar(s, 0, 0)).toBe('E4:4 F4:4 G4:4 A4:4 || C4:1');
    expect(bar(s, 0, 1)).toBe('C5:4 B4:4 A4:4 G4:4');
    const lower = s.parts[0].staves[0].measures[0].voices[1].events[0];
    const upper = (i: number, x = s, mi = 0) => x.parts[0].staves[0].measures[mi].voices[0].events[i];
    expect(C.locate(s, lower.id)).toMatchObject({ mi: 0, vi: 1, ei: 0 });
    // Left/right stays in the voice; Alt+down reaches the lower voice from the upper one.
    expect(C.neighbour(s, upper(0).id, 1)).toBe(upper(1).id);
    expect(C.neighbour(s, lower.id, 1)).toBeNull();
    expect(C.staffNeighbour(s, upper(0).id, 1)).toBe(lower.id);
    // Edits work on the lower voice like any other.
    expect(bar(C.changePitch(s, lower.id, -1), 0, 0)).toBe('E4:4 F4:4 G4:4 A4:4 || B3:1');
    // The upper voice is in the way of the whole note, and the other way round.
    expect(C.moveToVoice(s, lower.id)).toMatch(/upper voice already has a note/);
    expect(C.moveToVoice(s, upper(0).id)).toMatch(/lower voice already has a note/);
    // Bar 2 has one voice: moving a note down makes the lower voice, keeps the event (and its id), and back again removes it.
    const b = upper(1, s, 1);
    const down = C.moveToVoice(s, b.id) as ScoreModel;
    expect(bar(down, 0, 1)).toBe('C5:4 r4 A4:4 G4:4 || r4 B4:4 r2');
    expect(C.locate(down, b.id)).toMatchObject({ mi: 1, vi: 1 });
    const back = C.moveToVoice(down, b.id) as ScoreModel;
    expect(bar(back, 0, 1)).toBe('C5:4 B4:4 A4:4 G4:4');
    expect(back.parts[0].staves[0].measures[1].voices).toHaveLength(1);
    // Deleting the only note of a lower voice removes the voice.
    const del = C.deleteNote(down, b.id);
    expect(del.parts[0].staves[0].measures[1].voices).toHaveLength(1);
    const drums = run(file(F.drumLoop())).score;
    const hit = drums.parts[0].staves[0].measures[0].voices[0].events.find((e) => e.kind === 'note')!;
    expect(C.moveToVoice(drums, hit.id)).toMatch(/drum staff has one voice/);
  });

  test('two voices: key changes respell both voices; joins keep notes; tuplets block a move', () => {
    // Bar 1: a held C#4 under moving quarters; bar 2: a held C#4 again, with the same upper line.
    const raw = file(F.smf([0, 1].flatMap((b) => [
      { ch: 0, p: 61, on: b * 1920, len: 1900 },
      ...[68, 70, 72, 73].map((p, i) => ({ ch: 0, p, on: b * 1920 + i * 480, len: 470 })),
    ])));
    const s = transcribe(raw, channelsOf(raw).map((c) => ({ ...c, twoVoices: true })), { ...defaultSettings(), key: { fifths: 2, mode: 'major' } }).score;
    expect(bar(s, 0, 1)).toBe('G#4:4 A#4:4 B#4:4 C#5:4 || C#4:1');
    const k = C.setKey(s, { fifths: -5, mode: 'major' }, 1);
    expect(bar(k, 0, 1)).toBe('Ab4:4 Bb4:4 C5:4 Db5:4 || Db4:1');
    // A whole event joining a chord: its notes keep their ids, a pitch already there sounds once, marks come along.
    const line = file(F.smf([
      ...[60, 62, 64, 65].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 })),
    ]));
    const one = transcribe(line, channelsOf(line).map((c) => ({ ...c, twoVoices: true })), { ...defaultSettings(), key: { fifths: 0, mode: 'major' } }).score;
    const first = one.parts[0].staves[0].measures[0].voices[0].events[0];
    const down = C.moveToVoice(C.toggleMark(one, first.id, 'accent'), first.id) as ScoreModel;
    const lowerNote = (down.parts[0].staves[0].measures[0].voices[1].events[0] as NoteEvent).notes[0];
    // Put a copy of it back in the upper voice: a new C4 quarter at beat 1, then join it down.
    const up = C.enterNote(down, down.parts[0].staves[0].measures[0].voices[0].events[0].id);
    const upper = up.parts[0].staves[0].measures[0].voices[0].events[0] as NoteEvent;
    const joined = C.moveToVoice(C.changePitch(up, upper.id, 7), upper.id) as ScoreModel;
    const chord = joined.parts[0].staves[0].measures[0].voices[1].events[0] as NoteEvent;
    expect(chord.notes.map((n) => n.pitch)).toEqual([60, 67]);
    expect(chord.marks).toContain('accent');
    expect(C.locate(joined, lowerNote.id)).toMatchObject({ vi: 1 });
    expect(C.locate(joined, upper.notes[0].id)).toMatchObject({ vi: 1 });
    // A tuplet in the other voice is in the way: refilling the bar would drop the moved note.
    const t = C.clone(one);
    const tup = { actual: 3, normal: 2, group: 't1' };
    t.parts[0].staves[0].measures[0].voices[1] = { events: [
      ...[0, 1, 2].map((i) => ({ id: `tr${i}`, kind: 'rest' as const, at: { n: i, d: 12 }, dur: { base: 8, dots: 0, tuplet: tup }, marks: [] })),
      { id: 'tn', kind: 'note' as const, at: { n: 1, d: 4 }, dur: { base: 4, dots: 0 }, marks: [], notes: [{ id: 'tnn', pitch: 48, vel: 80, spelling: { step: 'C', alter: 0, octave: 3 } }] },
      { id: 'tr', kind: 'rest' as const, at: { n: 1, d: 2 }, dur: { base: 2, dots: 0 }, marks: [] },
    ] };
    expect(C.moveToVoice(t, t.parts[0].staves[0].measures[0].voices[0].events[0].id)).toMatch(/lower voice has a tuplet there/);
  });

  test('grace notes: selected and deleted, take no length, tie or voice; go with their main note', () => {
    // C D (grace E♭) E F, quarters; then a held G tied over into bar 2.
    const raw = file(F.smf([
      { ch: 0, p: 60, on: 0, len: 470 },
      { ch: 0, p: 62, on: 480, len: 470 },
      { ch: 0, p: 63, on: 925, len: 30 },
      { ch: 0, p: 64, on: 960, len: 470 },
      { ch: 0, p: 65, on: 1440, len: 470 },
    ]));
    const s = run(raw).score;
    const evs = s.parts[0].staves[0].measures[0].voices[0].events;
    const gi = evs.findIndex((e) => e.grace);
    const g = evs[gi];
    expect(g.kind === 'note' && g.notes[0].pitch).toBe(63);
    // Arrows reach it like any note, between D and E.
    expect(C.neighbour(s, evs[gi - 1].id, 1)).toBe(g.id);
    expect(C.neighbour(s, g.id, 1)).toBe(evs[gi + 1].id);
    // It has no length, tie, trill or other voice to change.
    expect(C.setDuration(s, g.id, 4)).toBe(s);
    expect(C.toggleDot(s, g.id)).toBe(s);
    expect(C.toggleTie(s, g.id)).toBe(s);
    expect(C.toggleMark(s, g.id, 'trill')).toBe(s);
    expect(C.moveToVoice(s, g.id)).toMatch(/grace note stays/);
    // Pitch edits work on it.
    const up = C.changePitch(s, g.id, 1);
    expect((up.parts[0].staves[0].measures[0].voices[0].events[gi] as NoteEvent).notes[0].pitch).toBe(64);
    // Delete removes it without leaving a rest: the bar reads as before the grace.
    const del = C.deleteNote(s, g.id);
    expect(bar(del)).toBe('C4:4 D4:4 E4:4 F4:4');
    expect(del.parts[0].staves[0].measures[0].voices[0].events.some((e) => e.grace)).toBe(false);
    expect(del.measures[0].edited).toBe(true);
    // Deleting its main note takes the grace along: a rest has nothing to lead into.
    const main = C.deleteNote(s, evs[gi + 1].id);
    expect(bar(main)).toBe('C4:4 D4:4 r4 F4:4');
    // Lengthening D over E drops E and its grace.
    const long = C.setDuration(s, evs[gi - 1].id, 2);
    expect(bar(long)).toBe('C4:4 D4:2 F4:4');
    // Moving E to the lower voice takes its grace along.
    const two = transcribe(raw, channelsOf(raw).map((c) => ({ ...c, twoVoices: true })), { ...defaultSettings(), key: { fifths: 0, mode: 'major' } }).score;
    const tev = two.parts[0].staves[0].measures[0].voices[0].events;
    const moved = C.moveToVoice(two, tev[tev.findIndex((e) => e.grace) + 1].id) as ScoreModel;
    const lower = moved.parts[0].staves[0].measures[0].voices[1].events;
    expect(lower.filter((e) => e.kind === 'note').map((e) => [!!e.grace, (e as NoteEvent).notes[0].pitch])).toEqual([[true, 63], [false, 64]]);
    expect(moved.parts[0].staves[0].measures[0].voices[0].events.some((e) => e.grace)).toBe(false);
    // A tie from D into a D after the grace goes when that D moves to the other voice.
    const tied = C.toggleTie(C.changePitch(two, tev[tev.findIndex((e) => e.grace) + 1].id, -2), tev[tev.findIndex((e) => e.grace) - 1].id);
    expect((tied.parts[0].staves[0].measures[0].voices[0].events[1] as NoteEvent).notes[0].tieToNext).toBe(true);
    const mv = C.moveToVoice(tied, tev[tev.findIndex((e) => e.grace) + 1].id) as ScoreModel;
    expect((mv.parts[0].staves[0].measures[0].voices[0].events[1] as NoteEvent).notes[0].tieToNext).toBeUndefined();
    // Two 16th graces before E; deleting one leaves a lone grace, written as an 8th like a fresh one.
    const pair = C.clone(s);
    const pe = pair.parts[0].staves[0].measures[0].voices[0].events;
    pe[gi].dur = { base: 16, dots: 0 };
    const g2 = structuredClone(pe[gi]) as NoteEvent;
    g2.id = 'g2';
    g2.notes = [{ ...g2.notes[0], id: 'g2n', pitch: 61 }];
    pe.splice(gi, 0, g2);
    const one = C.deleteNote(pair, 'g2').parts[0].staves[0].measures[0].voices[0].events;
    expect(one.filter((e) => e.grace).map((e) => e.dur.base)).toEqual([8]);
    // Key changes take the direction of a line from its timed notes, and never a tie into the bar from a grace.
    const keyed = bar(C.setKey(s, { fifths: -3, mode: 'major' }), 0, 0);
    expect(keyed).toMatch(/ grace \S+ /);
    expect(keyed.replace(/ grace \S+/, '')).toBe(bar(C.setKey(del, { fifths: -3, mode: 'major' }), 0, 0));
  });

  test('trill: toggled on a note, on the first note of a tie chain, kept by edits, refused on drums', () => {
    // A whole-note G tied into a half note, then a quarter A.
    const s = run(file(F.smf([{ ch: 0, p: 67, on: 0, len: 2870 }, { ch: 0, p: 69, on: 2880, len: 470 }]))).score;
    const first = s.parts[0].staves[0].measures[0].voices[0].events[0] as NoteEvent;
    expect(first.notes[0].tieToNext).toBe(true);
    const cont = s.parts[0].staves[0].measures[1].voices[0].events[0];
    // Toggling it on the tied continuation puts it on the first note, which carries it over the chain.
    const t = C.toggleMark(s, cont.id, 'trill');
    expect(t.parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual(['trill']);
    expect(t.parts[0].staves[0].measures[1].voices[0].events[0].marks).toEqual([]);
    expect(t.measures[0].edited).toBe(true);
    expect(C.tieChainStart(t, cont.id)?.e.id).toBe(first.id);
    // Off again, from either note.
    expect(C.toggleMark(t, first.id, 'trill').parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual([]);
    // Pitch, spelling and length edits keep it; delete takes it with the note.
    const up = C.changePitch(t, first.id, 2);
    expect(up.parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual(['trill']);
    expect(C.respellNote(t, first.id).parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual(['trill']);
    const short = C.setDuration(t, first.id, 2);
    expect(short.parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual(['trill']);
    expect(C.deleteNote(t, first.id).parts[0].staves[0].measures[0].voices[0].events[0].marks).toEqual([]);
    const drums = run(file(F.drumLoop())).score;
    const hit = drums.parts[0].staves[0].measures[0].voices[0].events.find((e) => e.kind === 'note')!;
    expect(C.toggleMark(drums, hit.id, 'trill')).toBe(drums);
    // A chord is one tie chain only while its first (lowest) note is tied, as engraving draws the trill.
    const ch = run(file(F.smf([{ ch: 0, p: 60, on: 0, len: 1900 }, { ch: 0, p: 64, on: 0, len: 1900 }, { ch: 0, p: 60, on: 1920, len: 1900 }, { ch: 0, p: 64, on: 1920, len: 1900 }]))).score;
    const c1 = ch.parts[0].staves[0].measures[0].voices[0].events[0] as NoteEvent;
    const c2 = ch.parts[0].staves[0].measures[1].voices[0].events[0];
    const upperTied = C.clone(ch);
    (upperTied.parts[0].staves[0].measures[0].voices[0].events[0] as NoteEvent).notes[1].tieToNext = true;
    expect(C.tieChainStart(upperTied, c2.id)?.e.id).toBe(c2.id);
    const lowerTied = C.clone(ch);
    (lowerTied.parts[0].staves[0].measures[0].voices[0].events[0] as NoteEvent).notes[0].tieToNext = true;
    expect(C.tieChainStart(lowerTied, c2.id)?.e.id).toBe(c1.id);
  });

  test('chord symbols: add, change, delete, reject', () => {
    let s = C.setChord(melody(), 0, 0, 'Cmaj7') as ScoreModel;
    expect(s.harmony[0].symbol.kind).toBe('maj7');
    s = C.setChord(s, 0, 0, 'Am') as ScoreModel;
    expect(s.harmony).toHaveLength(1);
    expect(C.setChord(s, 0, 0, 'xyz')).toMatch(/Not a chord/);
    s = C.setChord(s, 0, 0, '') as ScoreModel;
    expect(s.harmony).toHaveLength(0);
  });
  test('drum pitch moves through the drum map', () => {
    const d = run(file(F.drumLoop())).score;
    const id = d.parts[0].staves[0].measures[0].voices[0].events[1].id; // hi-hat
    const up = C.changePitch(d, id, -1);
    expect(eventText(up.parts[0].staves[0].measures[0].voices[0].events[1])).toBe('F5x:8'); // ride, top line
  });
  test('re-transcribe keeps edited bars', () => {
    const raw = file(F.chordPad());
    const s = run(raw).score;
    const edited = C.deleteNote(s, s.parts[0].staves[0].measures[2].voices[0].events[0].id);
    const fresh = run(raw).score;
    const merged = C.mergeRetranscribed(edited, fresh, 0, 5, false);
    expect(bar(merged, 0, 2)).toBe('r1'.replace('r1', bar(edited, 0, 2)));
    const forced = C.mergeRetranscribed(edited, fresh, 0, 5, true);
    expect(bar(forced, 0, 2)).toBe('[F3 A3 C4 E4]:1');
  });

  test('grand staff: the lower staff is selected, navigated and edited like any other', () => {
    const raw = file(F.smf([72, 48, 76, 43].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 }))));
    const chans = channelsOf(raw).map((c) => ({ ...c, grandStaff: true }));
    const s = transcribe(raw, chans, { ...defaultSettings(), key: { fifths: 0, mode: 'major' } }).score;
    const [upper, lower] = s.parts[0].staves;
    expect(lower).toBeDefined();
    const low = lower.measures[0].voices[0].events.find((e) => e.kind === 'note')!;
    const loc = C.locate(s, low.id)!;
    expect([loc.pi, loc.si]).toEqual([0, 1]);
    // Up a semitone, on the lower staff.
    const up = C.changePitch(s, low.id, 1);
    const moved = up.parts[0].staves[1].measures[0].voices[0].events.find((e) => e.id === low.id);
    expect(moved?.kind === 'note' && moved.notes[0].pitch).toBe(49);
    // Delete makes a rest there; the upper staff is untouched.
    const del = C.deleteNote(s, low.id);
    expect(del.parts[0].staves[1].measures[0].voices[0].events.some((e) => e.id === low.id)).toBe(false);
    expect(del.parts[0].staves[0]).toEqual(upper);
    // Alt+Down from the upper staff reaches the lower one; the clef is per staff.
    const top = upper.measures[0].voices[0].events[0];
    expect(C.locate(s, C.staffNeighbour(s, top.id, 1)!)?.si).toBe(1);
    expect(C.setClef(s, s.parts[0].id, 1, 'treble8vb').parts[0].staves.map((x) => x.clefs[0].clef)).toEqual([upper.clefs[0].clef, 'treble8vb']);
  });
});
