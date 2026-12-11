/** Designed states that depend only on what was opened, kept apart from the App so they can be tested alone. */
import { h } from '@miditools/ui';
import type { EngineInput } from '../engine';

export const NOTHING_PLAYING = 'Nothing playing yet.';
export const NO_NOTES_IN_FILE = 'No notes in this file.';

/** True when the stream has at least one note-on with velocity above 0 (a note-on at 0 is a note-off). */
export const hasNotes = (events: readonly EngineInput[]): boolean => events.some((e) => (e.bytes[0] & 0xf0) === 0x90 && (e.bytes[2] ?? 0) > 0);

/** What a card says when nothing is running: an opened file without notes says so instead of "nothing playing". */
export const idleText = (file: { events: readonly EngineInput[] } | null): string => (file && !hasNotes(file.events) ? NO_NOTES_IN_FILE : NOTHING_PLAYING);

/** The notice for a file that holds MIDI (tempo, controllers, SysEx) but no notes. */
export const noNotesNotice = (name: string): HTMLElement =>
  h('p', {}, h('strong', {}, `No notes in ${name}. `), 'It holds MIDI, but no notes to analyse (only tempo, controllers or SysEx, for example). Open another file or record from an input.');
