/** What every dashboard card declares (proposal §7, §10). The dashboard draws the frame; the card draws its body. */
import type { Snapshot } from '../../engine';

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
