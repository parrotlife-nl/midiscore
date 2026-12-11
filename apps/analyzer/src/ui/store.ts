/**
 * The dashboard in browser storage (Core spec §4.7), in core's shared database under the `analyzer` namespace: one record with the
 * current layout (positions, sizes, view options) and the layouts saved under a name. The record carries a schema
 * version; a record of another version is not loaded, with a notice, and nothing is migrated.
 */
import { storeGet, storePut } from '@miditools/core';
import { CARDS } from './cards';
import { LayoutError, parseLayout, type Catalog, type Layout } from './layout';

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
  get: (key) => storeGet('analyzer', key),
  put: (key, value) => storePut('analyzer', key, value),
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

/** Writes the dashboard one write at a time; changes that arrive meanwhile collapse into one write of the latest. */
export class DashboardSaver {
  private next: DashboardState | null = null;
  private running: Promise<void> | null = null;
  /** Writes started, for tests. */
  writes = 0;

  constructor(
    private kv: KeyValue = browserStore,
    private onError: (e: unknown) => void = () => {},
    /** Told when the saver starts and stops having unwritten changes. */
    private onBusy: (busy: boolean) => void = () => {},
  ) {}

  save(state: DashboardState) {
    this.next = state;
    if (!this.running) {
      this.onBusy(true);
      this.running = this.flush();
    }
  }

  /**
   * The page is going away: write the latest state now instead of after the write in flight. IndexedDB commits
   * transactions on one store in the order they start, so this one still lands last, and a transaction that has
   * started survives the unload where a queued promise would not.
   */
  flushNow() {
    if (!this.next) return;
    const state = this.next;
    this.next = null;
    this.writes++;
    saveDashboard(state, this.kv).catch(this.onError);
  }

  /** Resolves when everything asked for is written. */
  idle = (): Promise<void> => this.running ?? Promise.resolve();

  /** The stored data was deleted: drop the change not yet written; resolves once the write in flight, if any, is done. */
  discard = (): Promise<void> => {
    this.next = null;
    return this.idle();
  };

  private async flush() {
    while (this.next) {
      const state = this.next;
      this.next = null;
      this.writes++;
      try {
        await saveDashboard(state, this.kv);
      } catch (e) {
        this.onError(e);
      }
    }
    this.running = null;
    this.onBusy(false);
  }
}

/** What persistence needs of the dashboard. */
export interface Persistable {
  onChange: (state: DashboardState) => void;
  state(): DashboardState;
  restore(state: DashboardState): void;
}

/**
 * Restore the stored dashboard and save every later change. Call it before the user can act: a change made while
 * loading wins over the stored layout (it is what the user sees), and stored saved layouts it did not touch are kept.
 */
export async function persistDashboard(
  dash: Persistable,
  kv: KeyValue = browserStore,
  onError?: (e: unknown) => void,
  onBusy?: (busy: boolean) => void,
): Promise<{ notice?: string; saver: DashboardSaver }> {
  let changed = false;
  dash.onChange = () => (changed = true);
  const { state, notice } = await loadDashboard(kv);
  const saver = new DashboardSaver(kv, onError, onBusy);
  if (changed) {
    const now = dash.state();
    const saved = [...(state?.saved ?? []).filter((s) => !now.saved.some((n) => n.name === s.name)), ...now.saved].sort((a, b) => a.name.localeCompare(b.name));
    dash.restore({ layout: now.layout, saved });
    saver.save(dash.state());
  } else if (state) dash.restore(state);
  dash.onChange = (s) => saver.save(s);
  return { ...(notice ? { notice } : {}), saver };
}
