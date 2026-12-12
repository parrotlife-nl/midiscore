/**
 * The last session in browser storage (proposal §12, Core spec §4.7): one record, `session` in the analyzer namespace,
 * holding the project file's text. Written after Stop and after marker changes, never per event: a long take is
 * large. Writes are coalesced like the dashboard's: one at a time, and requests meanwhile collapse into one write of
 * the latest, serialised only when its turn comes. The first write waits for an idle moment, so the click that asked
 * for it (Stop, a marker) is not held up by serialising.
 */
import { browserStore, type KeyValue } from '../ui/store';

export const SESSION_KEY = 'session';

const defer = (f: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => f(), { timeout: 1000 }) : setTimeout(f, 0));

export class SessionAutosave {
  private next: (() => string) | null = null;
  private running: Promise<void> | null = null;
  /** A session is stored (or about to be): the Open panel offers to reopen it. */
  stored = false;
  /** Writes started, for tests. */
  writes = 0;

  constructor(
    private kv: KeyValue = browserStore,
    private onError: (e: unknown) => void = () => {},
  ) {}

  /** Learns whether a session is stored, for the Open panel's offer. */
  async probe(): Promise<boolean> {
    try {
      this.stored = this.stored || (await this.kv.get(SESSION_KEY)) !== undefined;
    } catch {
      // No storage (private window): nothing to reopen.
    }
    return this.stored;
  }

  /** The stored session's text, if any. */
  load = (): Promise<string | undefined> => this.kv.get(SESSION_KEY);

  save(text: () => string) {
    this.next = text;
    this.stored = true;
    if (!this.running) this.running = new Promise<void>((r) => defer(r)).then(() => this.flush());
  }

  idle = (): Promise<void> => this.running ?? Promise.resolve();

  /** The stored data was deleted: drop what is not yet written and forget the session; resolves when the write in flight is done. */
  cleared(): Promise<void> {
    this.next = null;
    this.stored = false;
    return this.idle();
  }

  private async flush() {
    while (this.next) {
      const make = this.next;
      this.next = null;
      this.writes++;
      try {
        await this.kv.put(SESSION_KEY, make());
      } catch (e) {
        this.onError(e);
      }
    }
    this.running = null;
  }
}
