/** File names and the markers file of the exports (proposal §12). */
import type { Marker } from '../ui/markers';

/** `analyzer-<yyyy-mm-dd-hhmm>.<ext>` in local time: the moment the user exported, as their clock shows it. */
export function exportName(ext: string, at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `analyzer-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}.${ext}`;
}

export const MARKERS_SCHEMA_VERSION = 1;

export interface MarkersExport {
  app: 'miditools';
  kind: 'analyzer-markers';
  schemaVersion: number;
  created: string;
  name: string;
  /** Time of the session's first message on the markers' timeline (ms), so each marker's place in the session is t − this. */
  sessionStartMs: number;
  markers: Marker[];
}

export function markersExport(markers: Marker[], sessionStartMs: number, name: string, created = new Date()): MarkersExport {
  return { app: 'miditools', kind: 'analyzer-markers', schemaVersion: MARKERS_SCHEMA_VERSION, created: created.toISOString(), name, sessionStartMs, markers };
}

export const markersJson = (x: MarkersExport) => `${JSON.stringify(x, null, 2)}\n`;
