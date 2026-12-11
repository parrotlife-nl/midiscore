/**
 * The dashboard in browser storage (Core spec §4.7), through core's IndexedDB key-value store: one record with the
 * current layout (positions, sizes, view options) and the layouts saved under a name. The record carries a schema
 * version; a record of another version is not loaded, with a notice, and nothing is migrated.
 */
import { storeGet, storePut } from '@miditools/core';
import { CARDS } from './cards';
import { LayoutError, parseLayout, type Catalog, type Layout } from './layout';

export const DB = 'miditools-analyzer';
const STORE = 'analyzer';
const KEY = 'dashboard';
export const DASHBOARD_SCHEMA_VERSION = 1;

export interface SavedLayout {
  name: string;
  layout: Layout;
}

export interface DashboardState {
  layout: Layout;
  saved: SavedLayout[];
}

/** Where the record lives; the browser's IndexedDB in the app, a map in tests. */
export interface KeyValue {
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string): Promise<void>;
}

export const browserStore: KeyValue = {
  get: (key) => storeGet(DB, STORE, key),
  put: (key, value) => storePut(DB, STORE, key, value),
};

export interface Loaded {
  /** Null when nothing usable is stored: the app starts from the ★ layout. */
  state: DashboardState | null;
  /** Why the stored dashboard was not loaded, for a notice. */
  notice?: string;
}

export const serialiseDashboard = (state: DashboardState): string => JSON.stringify({ schemaVersion: DASHBOARD_SCHEMA_VERSION, layout: state.layout, saved: state.saved });

export function parseDashboard(json: string, cat: Catalog = CARDS): Loaded {
  let data: { schemaVersion?: unknown; layout?: unknown; saved?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    return { state: null, notice: 'The saved dashboard could not be read, so the default layout is shown.' };
  }
  if (!data || typeof data !== 'object') return { state: null, notice: 'The saved dashboard could not be read, so the default layout is shown.' };
  if (data.schemaVersion !== DASHBOARD_SCHEMA_VERSION)
    return {
      state: null,
      notice: `The saved dashboard has storage version ${JSON.stringify(data.schemaVersion)}; this Analyzer reads version ${DASHBOARD_SCHEMA_VERSION} only, so it was not loaded. Your next change to the dashboard replaces it.`,
    };
  try {
    const layout = parseLayout(data.layout, cat);
    const saved: SavedLayout[] = [];
    for (const s of Array.isArray(data.saved) ? (data.saved as { name?: unknown; layout?: unknown }[]) : [])
      if (s && typeof s.name === 'string' && s.name.trim() && !saved.some((x) => x.name === s.name)) saved.push({ name: s.name, layout: parseLayout(s.layout, cat) });
    return { state: { layout, saved } };
  } catch (e) {
    return { state: null, notice: `The saved dashboard was not loaded: ${e instanceof LayoutError ? e.message : 'it could not be read.'}` };
  }
}

export async function loadDashboard(kv: KeyValue = browserStore, cat: Catalog = CARDS): Promise<Loaded> {
  let json: string | undefined;
  try {
    json = await kv.get(KEY);
  } catch {
    return { state: null, notice: 'Browser storage is unavailable (private window?): dashboard changes last until you close the page.' };
  }
  return json === undefined ? { state: null } : parseDashboard(json, cat);
}

export const saveDashboard = (state: DashboardState, kv: KeyValue = browserStore): Promise<void> => kv.put(KEY, serialiseDashboard(state));
