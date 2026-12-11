/** Project file (JSON) and IndexedDB auto-save (proposal §5.7). */
import { storeGet, storePut, type RawRecording } from '@miditools/core';
import { SCHEMA_VERSION, defaultSettings, type ChannelSettings, type ScoreModel, type TranscriptionSettings } from '@miditools/notation';

export interface Project {
  format: 'midiscore-project';
  schemaVersion: number;
  savedAt: string;
  raw: RawRecording | null;
  channels: ChannelSettings[];
  settings: TranscriptionSettings;
  score: ScoreModel | null;
}

export function makeProject(raw: RawRecording | null, channels: ChannelSettings[], settings: TranscriptionSettings, score: ScoreModel | null): Project {
  return { format: 'midiscore-project', schemaVersion: SCHEMA_VERSION, savedAt: new Date().toISOString(), raw, channels, settings, score };
}

/** Load and migrate a project. */
export function parseProject(json: string): Project {
  const p = JSON.parse(json) as Project;
  if (p.format !== 'midiscore-project') throw new Error('This is not a Midiscore project file.');
  if (p.schemaVersion > SCHEMA_VERSION) throw new Error('This project was saved by a newer version of Midiscore.');
  // migrations go here (schemaVersion 1 is the first)
  p.settings = { ...defaultSettings(), ...p.settings };
  return p;
}

const DB = 'midiscore';
const STORE = 'autosave';

export async function autosave(p: Project): Promise<void> {
  try {
    await storePut(DB, STORE, 'current', JSON.stringify(p));
  } catch {
    /* storage unavailable (private mode): ignore */
  }
}

export async function loadAutosave(): Promise<Project | null> {
  try {
    const json = await storeGet(DB, STORE, 'current');
    return json ? parseProject(json) : null;
  } catch {
    return null;
  }
}
