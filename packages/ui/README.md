# @miditools/ui

Shared UI for every tool (Core spec §3): design tokens (`src/tokens.css`, see `DESIGN.md`, loaded by importing the
package), DOM helpers (`h`, `select`, `ICON`) and the live piano roll (`drawRoll`).

## Shared shelf (`src/shelf.ts`)

The shelf panel and button, on top of core's shelf API (see `packages/core/README.md`).

```ts
import { mountShelf, putOnShelfButton } from '@miditools/ui';

// A panel listing the shelf: name, source tool, date, device and slot, size; Open, Rename, Remove per file.
const view = mountShelf(panelEl, {
  onOpen: (entry, data) => loadMidi(data, entry.name),
  filter: (e) => e.source !== 'librarian',   // optional
});
view.destroy();                               // when the panel goes away

// A button that puts the current file on the shelf and confirms next to it.
putOnShelfButton(toolbarEl, () => ({ name: title, source: 'toolbox', data: writeSmf(song) }));
```

- Rename and Remove work inline in the row; Remove asks "Remove from the shelf?" first (no modal dialogs).
- The panel refreshes on every shelf change, from this tab or another, and shows refusals (another schema version,
  unavailable storage) as a plain message in place of the list.
- `make()` may return null (nothing to put) or a promise. Styling uses `mt-shelf-*` classes and design tokens only.

### Adopting it in a tool

1. Producers: add `putOnShelfButton(el, () => ({ name, source: '<tool>', data }))` where the tool exports a MIDI file,
   or call `shelfPut` from an existing action and show its `ShelfError` message on failure.
2. Consumers: mount `mountShelf(el, { onOpen })` where the tool opens files, and feed `data` to the same reader as a
   file from disk.
3. Tests: `installFakeIndexedDB()` from `tests/fake-indexeddb.ts`, jsdom for the panel.
