/** What every dashboard card declares (proposal §7, §10). The dashboard draws the frame; the card draws its body. */
import type { Snapshot } from '../../engine';
import type { Link } from '../link';
import type { Marker } from '../markers';

/** One view switch in a card header: an id, its options [value, label], and the default. */
export interface ViewGroup {
  id: string;
  label: string;
  options: [string, string][];
  initial: string;
}

/** Shared state the cards may read or change, beyond the snapshot. */
export interface CardEnv {
  /** Port id → display name ("demo" → "Demo"). */
  portName(port: string): string;
  /** Voice id → lane name ("Demo · ch 10"). */
  voiceName(voice: string): string;
  /** Pitch classes highlighted in the piano roll ("highlight outside notes"). */
  highlight: ReadonlySet<number>;
  setHighlight(pcs: number[]): void;
  /** True while the session is running (live or replay); false shows the whole-session result of a stopped one. */
  live: boolean;
  /** What a card says when there is nothing to show and nothing is running. */
  idle: string;
  /** Point at something in the piano roll while a chord or step is hovered or focused; null lets go. */
  setLink(link: Link | null): void;
  /** Markers of this session, oldest first. */
  markers: readonly Marker[];
  /** The marker whose stored snapshot the dashboard shows, or null for the live (or session) result. */
  viewing: number | null;
  /** Show the dashboard and the roll as they were at this marker. */
  openMarker(id: number): void;
  /** Tempo set on the device sending clock (BPM); tempo accuracy is judged only against it. Null: unknown. */
  nominalBpm: number | null;
  setNominalBpm(bpm: number | null): void;
}

export interface CardBody {
  el: HTMLElement;
  /** Called with every snapshot (≤10×/s). `views` holds the value of each view group. */
  update(snap: Snapshot, views: Record<string, string>, env: CardEnv): void;
}

export interface CardModule {
  id: string;
  title: string;
  /** One line: the question the card answers, shown under the title as a tooltip. */
  explain: string;
  /** Grid size limits in columns × rows of the dashboard grid. */
  min: { w: number; h: number };
  max: { w: number; h: number };
  /** Size when added from the library, if not its smallest. */
  size?: { w: number; h: number };
  views: ViewGroup[];
  create(): CardBody;
}

/** Re-render only when the data a card shows has changed: snapshots arrive 10×/s, most change nothing visible. */
export function memo<T>(render: (data: T, views: Record<string, string>, env: CardEnv) => void, key: (snap: Snapshot) => T) {
  let last = '';
  return (snap: Snapshot, views: Record<string, string>, env: CardEnv) => {
    const data = key(snap);
    const sig = JSON.stringify([data, views, [...env.highlight], env.live]);
    if (sig === last) return;
    last = sig;
    render(data, views, env);
  };
}

/** The element whose hover or focus set the current link; null when nothing points. */
let pointing: Element | null = null;

/** Hovering or focusing `el` points the piano roll at `link` (proposal §10); leaving lets go. */
export function pointsAt(el: HTMLElement | SVGElement, env: CardEnv, link: Link) {
  const on = () => {
    pointing = el;
    env.setLink(link);
  };
  const off = () => {
    if (pointing === el) pointing = null;
    env.setLink(null);
  };
  el.addEventListener('pointerenter', on);
  el.addEventListener('focus', on);
  el.addEventListener('pointerleave', off);
  el.addEventListener('blur', off);
}

/**
 * Rebuilds a card body whose elements point at the roll. The new elements are new nodes: keyboard focus moves to the
 * one with the same `data-key` (bar:beat), and a link set by an element that is gone is let go, or the roll would
 * keep showing and scrolling to it. Removing a node fires no blur or pointerleave, so this is done here.
 */
export function rebuildLinked(root: HTMLElement, env: CardEnv, build: () => void) {
  const active = document.activeElement;
  const key = active && root.contains(active) ? ((active as HTMLElement | SVGElement).dataset?.key ?? null) : null;
  const owned = pointing !== null && root.contains(pointing);
  build();
  const again = key === null ? undefined : [...root.querySelectorAll<HTMLElement | SVGElement>('[data-key]')].find((e) => e.dataset.key === key);
  if (again) again.focus();
  else if (owned) {
    pointing = null;
    env.setLink(null);
  }
}
