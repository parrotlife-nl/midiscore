# Third-party notices

Midiscore itself is MIT licensed (see `LICENSE`). It ships the following
third-party software to the browser.

## Verovio 6.4.1 — LGPL-3.0-only

Music engraving. <https://www.verovio.org> · source: <https://github.com/rism-digital/verovio>

Verovio is served **unmodified, as separate files** (`vendor/verovio/verovio-module.mjs`
and `vendor/verovio/verovio.mjs`, copied from the `verovio` npm package's `dist`
folder) and loaded at runtime. It is not bundled into Midiscore's own code. To use
a different build of Verovio, replace those two files with your own build of the
same interface; nothing else needs to change. The full LGPL-3.0 text is at
<https://www.gnu.org/licenses/lgpl-3.0.txt> and in the Verovio source repository.

## Bundled into the application code (all permissive)

| Package | Licence | Purpose |
|---|---|---|
| midi-file 1.2.4 | MIT | Standard MIDI File read/write |
| jsPDF 4.2.1 | MIT | PDF documents |
| svg2pdf.js 2.9.0 | MIT | SVG to PDF |
| fflate, pako | MIT; MIT AND Zlib | compression (jsPDF) |
| html2canvas, canvg, dompurify and their helpers | MIT; DOMPurify MPL-2.0 OR Apache-2.0 (used under Apache-2.0) | optional jsPDF features, loaded on demand |
| core-js, regenerator-runtime, @babel/runtime | MIT | runtime helpers (jsPDF) |

The complete, machine-checked list of production packages and licences is produced
by `npm run check:licenses`, which fails the build when anything outside the
allow-list appears.

## Fonts

None are shipped. The interface uses system fonts; music symbols come from
Verovio (Leipzig font, SIL Open Font License 1.1, embedded in Verovio) and are
drawn as paths in the score and in PDFs.
