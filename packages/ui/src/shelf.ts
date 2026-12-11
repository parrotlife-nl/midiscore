/** The shared shelf (Core spec §4.7) as a panel any tool can mount, plus the button that puts a file on it. */
import { onShelfChange, shelfList, shelfOpen, shelfPut, shelfRemove, shelfRename, type ShelfEntry, type ShelfPut, type ShelfSource } from '@miditools/core';
import { h } from './dom';
import './shelf.css';

const TOOL_NAMES: Record<ShelfSource, string> = { analyzer: 'Analyzer', score: 'Score', practice: 'Practice', toolbox: 'Toolbox', librarian: 'Librarian' };

export function shelfSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ShelfView {
  /** Reload the list now (it also reloads by itself whenever the shelf changes). */
  refresh(): Promise<void>;
  /** Stop listening for changes and empty the element. */
  destroy(): void;
}

export interface MountShelfOptions {
  onOpen(entry: ShelfEntry, data: Uint8Array): void;
  /** Show only some entries, e.g. those a tool can read. */
  filter?: (e: ShelfEntry) => boolean;
}

/** Lists the shelf in `el` with Open, Rename and Remove per file; removing asks inline first. */
export function mountShelf(el: HTMLElement, opts: MountShelfOptions): ShelfView {
  const list = h('ul', { class: 'mt-shelf-list' });
  const message = h('p', { class: 'mt-shelf-message', role: 'status' });
  el.classList.add('mt-shelf');
  el.replaceChildren(message, list);
  // Which row is being renamed or confirmed survives a refresh, so a change in another tab doesn't drop the user's edit.
  let editing: { id: string; mode: 'rename' | 'remove' } | null = null;
  let entries: ShelfEntry[] = [];

  const say = (text: string) => {
    message.textContent = text;
    message.hidden = !text;
  };

  const act = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch (e) {
      say(errorText(e));
    }
  };

  function row(e: ShelfEntry): HTMLLIElement {
    const facts = [TOOL_NAMES[e.source], date(e.added)];
    if (e.device) facts.push(e.device.alias ?? e.device.profile);
    if (e.slot) facts.push(`slot ${e.slot}`);
    facts.push(shelfSize(e.bytes));
    const done = () => {
      editing = null;
      render();
    };

    if (editing?.id === e.id && editing.mode === 'rename') {
      const input = h('input', { class: 'mt-shelf-input', value: e.name, 'aria-label': 'New name' });
      const save = () => act(async () => {
        editing = null;
        await shelfRename(e.id, input.value);
        await refresh();
      });
      input.addEventListener('keydown', (k) => {
        if (k.key === 'Enter') void save();
        if (k.key === 'Escape') done();
      });
      queueMicrotask(() => input.select());
      return h('li', { class: 'mt-shelf-row', 'data-id': e.id }, input,
        h('span', { class: 'mt-shelf-actions' },
          h('button', { class: 'mt-shelf-btn', type: 'button', onclick: () => void save() }, 'Save'),
          h('button', { class: 'mt-shelf-btn', type: 'button', onclick: done }, 'Cancel')));
    }

    const actions =
      editing?.id === e.id && editing.mode === 'remove'
        ? h('span', { class: 'mt-shelf-actions', role: 'group', 'aria-label': 'Confirm removal' },
            h('span', { class: 'mt-shelf-ask' }, 'Remove from the shelf?'),
            h('button', { class: 'mt-shelf-btn', type: 'button', onclick: () => act(async () => {
              editing = null;
              await shelfRemove(e.id);
              await refresh();
            }) }, 'Remove'),
            h('button', { class: 'mt-shelf-btn', type: 'button', onclick: done }, 'Keep'))
        : h('span', { class: 'mt-shelf-actions' },
            h('button', { class: 'mt-shelf-btn', type: 'button', onclick: () => act(async () => {
              const got = await shelfOpen(e.id);
              if (!got) {
                say(`"${e.name}" is no longer on the shelf.`);
                await refresh();
                return;
              }
              opts.onOpen(got.entry, got.data);
            }) }, 'Open'),
            h('button', { class: 'mt-shelf-btn', type: 'button', onclick: () => ((editing = { id: e.id, mode: 'rename' }), render()) }, 'Rename'),
            h('button', { class: 'mt-shelf-btn', type: 'button', onclick: () => ((editing = { id: e.id, mode: 'remove' }), render()) }, 'Remove'));

    return h('li', { class: 'mt-shelf-row', 'data-id': e.id },
      h('span', { class: 'mt-shelf-name', title: e.note ?? e.name }, e.name),
      h('span', { class: 'mt-shelf-facts' }, facts.join(' · ')),
      actions);
  }

  function render() {
    if (editing && !entries.some((e) => e.id === editing!.id)) editing = null;
    list.replaceChildren(...entries.map(row));
    if (!entries.length) say(opts.filter ? 'No files on the shelf that this tool can open.' : 'The shelf is empty. Files you put on the shelf in any Miditools tool show up here.');
  }

  async function refresh() {
    try {
      const all = await shelfList();
      entries = opts.filter ? all.filter(opts.filter) : all;
      say('');
      render();
    } catch (e) {
      entries = [];
      list.replaceChildren();
      say(errorText(e));
    }
  }

  const off = onShelfChange(() => void refresh());
  void refresh();
  return {
    refresh,
    destroy() {
      off();
      el.classList.remove('mt-shelf');
      el.replaceChildren();
    },
  };
}

/** A button in `el` that puts the file `make()` returns on the shelf and says so in plain words. */
export function putOnShelfButton(el: HTMLElement, make: () => ShelfPut | null | Promise<ShelfPut | null>, label = 'Put on shelf'): HTMLButtonElement {
  const status = h('span', { class: 'mt-shelf-status', role: 'status' });
  const button = h('button', { class: 'mt-shelf-btn', type: 'button' }, label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const input = await make();
      if (!input) return;
      const entry = await shelfPut(input);
      status.textContent = `"${entry.name}" is on the shelf.`;
    } catch (e) {
      status.textContent = errorText(e);
    } finally {
      button.disabled = false;
    }
  });
  el.append(button, status);
  return button;
}
