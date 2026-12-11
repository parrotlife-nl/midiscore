# @miditools/ui

Shared UI pieces (Core spec §3): design tokens (`tokens.css`, loaded by importing the package), DOM helpers (`h`,
`select`, `ICON`) and the live piano roll (`drawRoll`). Import only from `@miditools/ui`; styles use the tokens only
(see DESIGN.md).

## Storage view and export reminders (`src/storage.ts`)

Browser storage can be cleared, so each tool shows what it keeps and reminds the user to export (Core spec §4.7).

```ts
const view = mountStorageView(el, { ns: 'timing', onDeleted: () => resetRuns() }); // omit ns: every tool with data
await view.refresh();                                  // after the tool saved something

const banner = exportReminderBanner(bannerEl, 'timing', () => exportAllRuns()); // { after: days } optional
await banner.refresh();                                // after saves; shows or hides itself
```

- The view lists space per tool, the browser's figure for the whole site and quota, and whether the data is kept
  until the user clears it; when it isn't, a "Keep my data" button asks the browser (`requestPersistence`).
- Delete asks first, inline, naming what will be lost (`STORAGE_LABELS[ns].data`), then calls `clearNamespace` and
  `onDeleted`.
- The banner shows "… are only in this browser. Export them so clearing browser data can't lose them." when
  `exportReminder(ns)` is due. Its Export button calls the tool's export; the tool's export path itself calls
  `noteExport(ns)` (it runs from the tool's own menu too), and the banner checks again afterwards. "Not now" hides it
  until the next page load.
- `formatBytes(n)`: `512 bytes`, `1.5 KB`, `12 MB`.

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
// In a fixed bar, report in the tool's own status line instead of a span next to the button.
putOnShelfButton(headerEl, make, { label: 'Put on shelf', say: (text, error) => setStatus(text, error) });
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
