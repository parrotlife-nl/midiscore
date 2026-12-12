# Third-party notices

Miditools itself is MIT licensed (see `LICENSE`). It ships the following
third-party software to the browser.

## Verovio 6.4.1 — LGPL-3.0-only

Music engraving. <https://www.verovio.org> · source: <https://github.com/rism-digital/verovio>

Verovio is served **unmodified, as separate files** (`vendor/verovio/verovio-module.mjs`
and `vendor/verovio/verovio.mjs`, copied from the `verovio` npm package's `dist`
folder) and loaded at runtime. It is not bundled into Miditools' own code. To use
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

## ZIP files — JSZip and its dependencies

Loaded on demand when a tool writes or reads a ZIP file (core's `zipFiles` and `unzipFiles`).

| Package | Licence | Copyright |
|---|---|---|
| jszip 3.10.2 | MIT OR GPL-3.0-or-later, used under MIT | Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso |
| pako 1.0.11 (jszip's own copy) | MIT AND Zlib | Vitaly Puzrin and Andrei Tuputcyn; zlib by Jean-loup Gailly and Mark Adler |
| lie 3.3.0 | MIT | Calvin Metcalf, Jordan Harband |
| immediate 3.0.6 | MIT | Barnesandnoble.com, llc, Donavon West, Domenic Denicola, Brian Cavalier |
| setimmediate 1.0.5 | MIT | Barnesandnoble.com, llc, Donavon West, and Domenic Denicola |
| readable-stream 2.3.8, string_decoder 1.1.1, core-util-is 1.0.3 | MIT | Node.js contributors |
| inherits 2.0.4 | ISC | Isaac Z. Schlueter |
| isarray 1.0.0 | MIT | Julian Gruber |
| process-nextick-args 2.0.1 | MIT | Calvin Metcalf |
| safe-buffer 5.1.2 | MIT | Feross Aboukhadijeh |
| util-deprecate 1.0.2 | MIT | Nathan Rajlich |

MIT licence, for the MIT packages above (each under its own copyright line):

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
> to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of
> the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
> THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
> IN THE SOFTWARE.

ISC licence (inherits):

> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
> granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING
> ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL,
> DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
> WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE
> OR PERFORMANCE OF THIS SOFTWARE.

Zlib licence (the zlib code pako is ported from), (C) 1995-2022 Jean-loup Gailly and Mark Adler:

> This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held
> liable for any damages arising from the use of this software.
>
> Permission is granted to anyone to use this software for any purpose, including commercial applications, and to
> alter it and redistribute it freely, subject to the following restrictions:
>
> 1. The origin of this software must not be misrepresented; you must not claim that you wrote the original
>    software. If you use this software in a product, an acknowledgment in the product documentation would be
>    appreciated but is not required.
> 2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original
>    software.
> 3. This notice may not be removed or altered from any source distribution.

## Device data — MIDI Guide, CC BY-SA 4.0

CC, NRPN and note data of the device profiles comes from MIDI Guide by Pencil Research
(<https://midi.guide>, source: <https://github.com/pencilresearch/midi>), licensed under
Creative Commons Attribution-ShareAlike 4.0. A pinned, unmodified copy is in
`profiles/midi-guide/` with its `LICENSE` and the commit in `source.json`. The resolved
profiles published at `/data/profiles/<version>/` are built on it and carry the same
licence, as do the extensions and overrides in `profiles/`. The vocabulary, the schemas
and the General MIDI profile are CC0. See `profiles/README.md`.

## Fonts

None are shipped. The interface uses system fonts; music symbols come from
Verovio (Leipzig font, SIL Open Font License 1.1, embedded in Verovio) and are
drawn as paths in the score and in PDFs.
