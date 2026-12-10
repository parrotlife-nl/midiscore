/** Project file (JSON) and IndexedDB auto-save (proposal §5.7). */
import type { RawRecording } from '../model/raw';
import { SCHEMA_VERSION, type ScoreModel } from '../model/score';
import { defaultSettings, type ChannelSettings, type TranscriptionSettings } from '../model/settings';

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

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function autosave(p: Project): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(JSON.stringify(p), 'current');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    /* storage unavailable (private mode): ignore */
  }
}

export async function loadAutosave(): Promise<Project | null> {
  try {
    const db = await open();
    const json = await new Promise<string | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get('current');
      r.onsuccess = () => resolve(r.result as string | undefined);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return json ? parseProject(json) : null;
  } catch {
    return null;
  }
}

export function download(data: Blob | Uint8Array | string, name: string, type: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const safeName = (s: string) => (s.trim() || 'Untitled').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
