/**
 * The Toolbox page: Files (left), Inspector and piano roll (centre), Operations and History (right).
 * The centre area shows the current file, a recipe being edited, or the Batch view (see recipes.ts).
 */
import { download } from '@miditools/core';
import { drawRoll, h, type LiveNote } from '@miditools/ui';
import { History } from '../history';
import { findProblems } from '../inspect/problems';
import { pairNotes, type Note } from '../notes';
import { OPERATIONS, getOp, runStep } from '../ops';
import { readMidi } from '../smf/read';
import { writeMidi } from '../smf/write';
import type { NamedFile, OpGroup, OpResult, Operation, Options, Step } from '../types';
import { optionForm } from './forms';
import { RecipeUI } from './recipes';
import { summaryOf, type SummaryView } from './summary';

interface Opened {
  id: number;
  name: string;
  bytes: number;
  /** The file as opened, for batch runs. */
  data: Uint8Array;
  skipped: string[];
  history: History;
}

/** What the page shows for the current file, computed once per render. */
interface View {
  outputs: NamedFile[];
  perStep: OpResult[];
  error?: string;
  shown: NamedFile | null;
  notes: Note[];
  summary: SummaryView | null;
}

const GROUPS: [OpGroup, string][] = [
  ['structure', 'Structure'],
  ['notes', 'Notes'],
  ['timing', 'Timing'],
  ['channels', 'Channels'],
  ['mapping', 'Mapping'],
  ['device', 'Device'],
];
/** Above these the page says the file is large and the roll may be cut short. */
const LARGE_NOTES = 20_000;
const LARGE_BYTES = 2_000_000;
const PX_PER_BEAT = 28; // drawRoll's fixed scale
const LABEL_W = 96;
const MAX_CANVAS = 30_000; // browsers refuse wider canvases

export class App {
  files: Opened[] = [];
  cur: Opened | null = null;
  outIndex = 0;
  op: Operation | null = null;
  opValues: Options = {};
  msg = { text: '', err: false };
  view: View | null = null;
  centre: 'file' | 'recipe' | 'batch' = 'file';
  recipes = new RecipeUI(this);
  private nextId = 1;

  el = {
    app: h('div', { id: 'app' }),
    top: h('header', { id: 'top' }),
    files: h('aside', { id: 'files', 'aria-label': 'Files' }),
    main: h('main', { id: 'main' }),
    side: h('aside', { id: 'side', 'aria-label': 'Operations and history' }),
    status: h('footer', { id: 'status' }),
    input: h('input', { type: 'file', accept: '.mid,.midi,audio/midi', multiple: true, hidden: true, 'aria-label': 'Open MIDI files' }) as HTMLInputElement,
    canvas: h('canvas', { id: 'roll', role: 'img', 'aria-label': 'Piano roll of the result' }),
    preview: h('p', { class: 'preview', role: 'status', 'aria-live': 'polite', 'aria-label': 'Preview' }),
  };

  init(root: HTMLElement) {
    const { app, top, files, main, side, status, input } = this.el;
    app.append(top, files, main, side, status, input);
    root.append(app);
    input.addEventListener('change', () => {
      void this.openFiles([...(input.files ?? [])]);
      input.value = '';
    });
    // The whole page takes drops, so a file let go next to the drop zone still opens.
    document.addEventListener('dragover', (e) => {
      e.preventDefault();
      app.classList.add('dragging');
    });
    document.addEventListener('dragleave', (e) => !e.relatedTarget && app.classList.remove('dragging'));
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      app.classList.remove('dragging');
      void this.openFiles([...(e.dataTransfer?.files ?? [])]);
    });
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.drawRoll());
    this.render();
  }

  // ── actions ──

  async openFiles(list: File[]) {
    const mids = list.filter((f) => /\.midi?$/i.test(f.name) || f.type === 'audio/midi');
    if (!mids.length) {
      if (list.length) this.flash('Only .mid and .midi files can be opened here.', true);
      return;
    }
    for (const f of mids) {
      const name = f.name.replace(/\.midi?$/i, '');
      try {
        const data = new Uint8Array(await f.arrayBuffer());
        const { file, skipped } = readMidi(data);
        const o: Opened = { id: this.nextId++, name, bytes: f.size, data, skipped, history: new History({ name, file }) };
        this.files.push(o);
        // Files opened while batching join the batch; they don't pull the page back to the file view.
        if (this.centre === 'batch') this.cur = o;
        else this.select(o, false);
        this.flash(skipped.length ? `Opened ${f.name} as far as possible: ${skipped.length} part(s) skipped.` : `Opened ${f.name}`, skipped.length > 0);
      } catch (err) {
        this.flash(`Could not open ${f.name}: ${(err as Error).message}`, true);
      }
    }
    this.render();
  }

  select(o: Opened, render = true) {
    this.cur = o;
    this.outIndex = 0;
    this.centre = 'file';
    if (render) this.render();
  }

  pickOp(op: Operation | null) {
    this.op = op;
    this.opValues = op ? structuredClone(op.defaults) : {};
    this.renderSide();
  }

  push(step: Step, label: string) {
    if (!this.cur) return;
    this.cur.history.push(step);
    const r = this.cur.history.result();
    const last = r.perStep[r.perStep.length - 1];
    this.flash(r.error ? `${label}: ${r.error}` : `${label}: ${last?.summary || 'done'}`, !!r.error);
    this.changed();
  }

  apply() {
    if (this.op) this.push({ op: this.op.id, ...this.opValues }, this.op.name);
  }

  undo() {
    if (!this.cur?.history.canUndo) return;
    this.cur.history.undo();
    this.flash('Undone');
    this.changed();
  }

  redo() {
    if (!this.cur?.history.canRedo) return;
    this.cur.history.redo();
    this.flash('Redone');
    this.changed();
  }

  exportShown(all = false) {
    const v = this.view;
    if (!this.cur || !v?.outputs.length) return;
    const edited = this.cur.history.steps.some((s) => !s.off);
    const list = all ? v.outputs : v.shown ? [v.shown] : [];
    // Never the opened file's own name once edited, so a download can't replace the original next to it.
    for (const out of list) download(writeMidi(out.file), `${out.name}${edited ? '-edited' : ''}.mid`, 'audio/midi');
    this.flash(`Exported ${list.length === 1 ? `${list[0].name}${edited ? '-edited' : ''}.mid` : `${list.length} files`}`);
  }

  private changed() {
    if (this.cur) this.outIndex = Math.min(this.outIndex, Math.max(0, this.cur.history.result().outputs.length - 1));
    this.render();
  }

  flash(text: string, err = false) {
    this.msg = { text, err };
    this.renderStatus();
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    // Text fields keep their own undo.
    if (t.matches('input[type=text], input[type=number], textarea')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (e.ctrlKey && k === 'y') {
      e.preventDefault();
      this.redo();
    }
  }

  // ── rendering ──

  private compute(): View | null {
    if (!this.cur) return null;
    const r = this.cur.history.result();
    const shown = r.outputs[this.outIndex] ?? null;
    const notes = shown ? pairNotes(shown.file) : [];
    return { ...r, shown, notes, summary: shown ? summaryOf(shown.file, shown.name) : null };
  }

  render() {
    this.view = this.compute();
    this.renderTop();
    this.renderFiles();
    this.renderMain();
    this.renderSide();
    this.renderStatus();
    this.recipes.afterRender();
  }

  private renderTop() {
    const c = this.cur;
    const shown = this.view?.shown;
    this.el.top.replaceChildren(
      h('h1', {}, 'Toolbox'),
      h('span', { class: 'fname', 'aria-label': 'Current file' }, c ? (shown && shown.name !== c.name ? `${c.name} → ${shown.name}` : c.name) : 'No file open'),
      h('span', { class: 'sep' }),
      h('button', { class: 'btn', disabled: !c?.history.canUndo, title: 'Undo (Ctrl+Z)', onclick: () => this.undo() }, 'Undo'),
      h('button', { class: 'btn', disabled: !c?.history.canRedo, title: 'Redo (Ctrl+Shift+Z)', onclick: () => this.redo() }, 'Redo'),
      h('span', { class: 'spacer' }),
      (this.view?.outputs.length ?? 0) > 1 ? h('button', { class: 'btn', onclick: () => this.exportShown(true) }, `Export all (${this.view!.outputs.length})`) : '',
      h('button', { class: 'btn primary', disabled: !shown, onclick: () => this.exportShown() }, 'Export'),
    );
  }

  private renderFiles() {
    this.el.files.replaceChildren(
      h('h2', {}, 'Files'),
      h('div', { class: 'drop' },
        h('p', {}, 'Drop .mid files here'),
        h('button', { class: 'btn', onclick: () => this.el.input.click() }, 'Open files…')),
      this.files.length
        ? h('ul', { class: 'filelist', 'aria-label': 'Opened files' },
            ...this.files.map((f) => h('li', {},
              h('button', { class: `file ${f === this.cur && this.centre === 'file' ? 'on' : ''}`, 'aria-current': f === this.cur && this.centre === 'file' ? 'true' : undefined, onclick: () => this.select(f) },
                h('span', { class: 'n' }, f.name), h('span', { class: 'lbl num' }, `${Math.max(1, Math.round(f.bytes / 1024))} KB`)))))
        : h('p', { class: 'lbl' }, 'Files you open stay in this list until you close the page. Nothing is uploaded.'),
      this.recipes.listEl(),
    );
  }

  private renderMain() {
    const v = this.view;
    const m = this.el.main;
    if (this.centre !== 'file') return void m.replaceChildren(this.recipes.mainEl());
    if (!this.cur || !v) {
      m.replaceChildren(h('div', { class: 'empty' },
        h('h2', {}, 'Open a MIDI file to inspect it'),
        h('p', {}, 'Drop .mid or .midi files anywhere on this page, or use Open files in the Files panel.'),
        h('p', { class: 'dim' }, 'Toolbox shows what is in the file and what is wrong with it, fixes problems in one click, and runs operations like transpose or quantize. Every step can be undone; the original stays untouched.'),
        h('button', { class: 'btn primary', onclick: () => this.el.input.click() }, 'Open files…')));
      return;
    }
    const notices: HTMLElement[] = [];
    if (this.cur.skipped.length)
      notices.push(h('div', { class: 'notice', role: 'note' },
        h('strong', {}, 'Damaged or non-standard file. '), 'Opened as far as possible; skipped:',
        h('ul', {}, ...this.cur.skipped.slice(0, 8).map((s) => h('li', {}, s))),
        this.cur.skipped.length > 8 ? h('p', { class: 'lbl' }, `and ${this.cur.skipped.length - 8} more`) : null));
    for (const w of v.summary?.warnings ?? []) notices.push(h('div', { class: 'notice', role: 'note' }, w));
    if (v.error) notices.push(h('div', { class: 'notice err', role: 'alert' }, v.error));
    if (v.notes.length > LARGE_NOTES || this.cur.bytes > LARGE_BYTES)
      notices.push(h('div', { class: 'notice', role: 'note' }, `Large file: ${v.notes.length.toLocaleString('en')} notes. Operations may take a moment.`));

    const outs = v.outputs.length > 1
      ? h('div', { class: 'outputs', role: 'group', 'aria-label': 'Outputs' },
          h('span', { class: 'lbl' }, `${v.outputs.length} outputs:`),
          ...v.outputs.map((o, i) => h('button', { class: `btn ${i === this.outIndex ? 'on' : ''}`, 'aria-pressed': String(i === this.outIndex), onclick: () => { this.outIndex = i; this.render(); } }, o.name)))
      : null;

    let stage: HTMLElement;
    if (!v.outputs.length) stage = h('div', { class: 'empty' }, h('h2', {}, 'The result is empty'), h('p', {}, 'The last operation left no file. Undo it, switch it off in History, or change its options.'));
    else if (!v.notes.length) stage = h('div', { class: 'empty' }, h('h2', {}, 'No notes'), h('p', {}, 'This result holds no notes. Tempo, controller and other events are still kept.'));
    else stage = h('div', { class: 'rollwrap' }, this.el.canvas);

    m.replaceChildren(...notices, h('section', { id: 'inspector', 'aria-label': 'Inspector' }, this.summaryEl(v), this.problemsEl(v)), outs ?? '', stage);
    this.drawRoll();
  }

  private summaryEl(v: View) {
    const s = v.summary;
    if (!s) return h('div');
    return h('div', { class: 'summary', role: 'region', 'aria-label': 'Summary' },
      h('h2', {}, 'Summary'),
      h('dl', {}, ...s.rows.flatMap(([k, val]) => [h('dt', {}, k), h('dd', { class: 'num', 'aria-label': k }, val)])),
      h('table', { class: 'tracks' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Track'), h('th', {}, 'Channels'), h('th', {}, 'Notes'))),
        h('tbody', {}, ...s.tracks.map((t) => h('tr', {},
          h('td', { class: 'num' }, String(t.index + 1)), h('td', {}, t.name),
          h('td', { class: 'num' }, t.channels.join(', ') || '–'), h('td', { class: 'num' }, String(t.notes)))))));
  }

  private problemsEl(v: View) {
    const probs = v.shown ? findProblems(v.shown.file) : [];
    return h('div', { class: 'problems', role: 'region', 'aria-label': 'Problems' },
      h('h2', {}, 'Problems'),
      probs.length
        ? h('ul', {}, ...probs.map((p) => h('li', {},
            h('div', { class: 'ptext' }, h('strong', {}, p.title), h('span', { class: 'num count' }, ` ${p.count}`), h('p', { class: 'lbl' }, p.detail)),
            p.fix ? h('button', { class: 'btn', 'aria-label': `Fix: ${p.title}`, onclick: () => this.push(p.fix!, `Fix ${p.title.toLowerCase()}`) }, 'Fix') : null)))
        : h('p', { class: 'lbl' }, 'No problems found.'));
  }

  drawRoll() {
    const v = this.view;
    const cv = this.el.canvas;
    if (!v?.summary || !v.notes.length || !cv.isConnected) return;
    const ppq = v.summary.ppq;
    const chans = [...new Set(v.notes.map((n) => n.ch))].sort((a, b) => a - b);
    const wrap = cv.parentElement!;
    cv.style.width = `${Math.min(MAX_CANVAS, Math.max(wrap.clientWidth, LABEL_W + v.summary.beats * PX_PER_BEAT + 40))}px`;
    cv.style.height = `${Math.max(160, wrap.clientHeight - 2)}px`;
    const notes: LiveNote[] = v.notes.map((n) => ({ ch: n.ch, pitch: n.pitch, vel: n.vel, start: n.start / ppq, end: n.end / ppq }));
    // drawRoll is a live view that follows "now"; a now far before bar 1 pins it to the start and hides its cursor.
    drawRoll(cv, { notes, now: -1e6, beatsPerBar: v.summary.beatsPerBar, channels: chans.map((ch) => ({ ch, name: ch === 9 ? 'Ch 10 drums' : `Ch ${ch + 1}` })) });
  }

  private renderSide() {
    const s = this.el.side;
    const has = !!this.view?.shown;
    const lib = h('div', { class: 'oplib' }, ...GROUPS.map(([g, label]) => {
      const ops = OPERATIONS.filter((o) => o.group === g);
      return ops.length
        ? h('div', { class: 'opgroup', role: 'group', 'aria-label': label }, h('h3', {}, label),
            h('div', { class: 'opbtns' }, ...ops.map((o) => h('button', {
              class: `btn op ${o === this.op ? 'on' : ''}`, 'aria-pressed': String(o === this.op), title: o.description, onclick: () => this.pickOp(o === this.op ? null : o),
            }, o.name))))
        : null;
    }));
    const op = this.op;
    const detail = op
      ? h('section', { class: 'opdetail', 'aria-label': `${op.name} options` },
          h('h3', {}, op.name), h('p', { class: 'lbl' }, op.description),
          optionForm(op.options, this.opValues, (vals) => { this.opValues = vals; this.renderPreview(); }),
          this.el.preview,
          h('button', { class: 'btn primary', disabled: !has, onclick: () => this.apply() }, 'Apply'))
      : h('p', { class: 'lbl' }, 'Pick an operation to see its options and what it would change.');
    s.replaceChildren(h('h2', {}, 'Operations'), lib, detail, this.historyEl());
    this.renderPreview();
  }

  /** Runs the chosen operation on the current result without keeping it, so the change is visible before Apply. */
  private renderPreview() {
    const op = this.op;
    const v = this.view;
    const p = this.el.preview;
    p.classList.remove('err');
    if (!op || !v?.shown) return void (p.textContent = op ? 'Open a file to preview.' : '');
    try {
      const r = runStep(v.outputs, { op: op.id, ...this.opValues });
      const outs = r.outputs.length === v.outputs.length ? '' : r.outputs.length ? ` → ${r.outputs.length} files` : ' → empty result';
      p.textContent = (r.changed ? r.summary : 'Nothing to change') + outs + (r.warnings.length ? ` (${r.warnings.join('; ')})` : '');
    } catch (err) {
      p.textContent = `Can't run: ${(err as Error).message}`;
      p.classList.add('err');
    }
  }

  private historyEl() {
    const c = this.cur;
    const steps = c?.history.steps ?? [];
    const per = this.view?.perStep ?? [];
    return h('section', { class: 'history', 'aria-label': 'History' },
      h('div', { class: 'hhead' }, h('h2', {}, 'History'),
        h('button', { class: 'btn small', disabled: !c?.history.canUndo, 'aria-label': 'Undo step', onclick: () => this.undo() }, 'Undo'),
        h('button', { class: 'btn small', disabled: !c?.history.canRedo, 'aria-label': 'Redo step', onclick: () => this.redo() }, 'Redo')),
      steps.length
        ? h('ol', { 'aria-label': 'Steps' }, ...steps.map((st, i) => {
            const name = getOp(st.op)?.name ?? st.op;
            return h('li', { class: st.off ? 'off' : '' },
              h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !st.off, 'aria-label': `Step ${i + 1} ${name} on`, onchange: () => { c!.history.toggle(i); this.changed(); } }), h('span', {}, name)),
              h('span', { class: 'lbl hsum' }, st.off ? 'off' : per[i]?.summary ?? ''),
              h('button', { class: 'x', 'aria-label': `Remove step ${i + 1} ${name}`, title: 'Remove', onclick: () => { c!.history.remove(i); this.changed(); } }, '×'));
          }))
        : h('p', { class: 'lbl' }, c ? 'No steps yet. The original file stays as it is; every step can be switched off or removed.' : ''),
      this.recipes.saveEl(),
    );
  }

  private renderStatus() {
    const v = this.view;
    this.el.status.replaceChildren(
      v?.summary ? h('span', { class: 'num' }, `${v.summary.notes} notes · ${v.summary.tracks.length} tracks`) : h('span', {}, 'No file'),
      h('span', { class: `msg ${this.msg.err ? 'err' : ''}`, role: 'status', 'aria-live': 'polite' }, this.msg.text),
      h('span', { class: 'spacer' }),
      h('span', {}, 'Works without Web MIDI: files never leave this computer.'),
      h('span', { class: 'keys' }, h('kbd', {}, 'Ctrl+Z'), ' undo ', h('kbd', {}, 'Ctrl+Shift+Z'), ' redo'),
      h('a', { href: '/', title: 'All Miditools tools' }, 'Miditools'),
    );
  }
}
