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
