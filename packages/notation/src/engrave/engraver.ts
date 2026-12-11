/**
 * Engraving interface (proposal §7.1): ScoreModel + page settings in; SVG pages, click-to-id mapping and a
 * playback timemap out. Verovio is the only implementation; nothing outside notation/src/engrave imports Verovio or MEI.
 */
import type { ScoreModel } from '../model/score';
import { scoreToMei, type MeiOptions } from './mei';

export interface PageSettings {
  pageSize: 'A4' | 'Letter';
  /** 'page' = paginated as printed; 'scroll' = one long system */
  view: 'page' | 'scroll';
  /** zoom for screen (100 = print size in px at 96 dpi-ish) */
  zoom?: number;
  /** width in px for scroll view wrapping (unused for 'scroll': one system) */
}

export interface Engraving {
  pages: string[];
  /** page size in mm (for PDF) */
  widthMm: number;
  heightMm: number;
}

export interface Engraver {
  render(score: ScoreModel, page: PageSettings, mei?: MeiOptions): Engraving;
  version(): string;
}

/** Minimal shape of the Verovio toolkit we use. */
export interface VerovioLike {
  setOptions(o: Record<string, unknown>): void;
  loadData(data: string): boolean;
  getPageCount(): number;
  renderToSVG(page: number): string;
  getVersion(): string;
  getLog(): string;
}

export const PAGE_MM = { A4: { w: 210, h: 297 }, Letter: { w: 215.9, h: 279.4 } };

export function createEngraver(tk: VerovioLike): Engraver {
  return {
    version: () => tk.getVersion(),
    render(score, page, meiOpts) {
      const mm = PAGE_MM[page.pageSize];
      const mei = scoreToMei(score, meiOpts);
      const common = {
        scale: page.zoom ?? 40,
        svgViewBox: true,
        svgHtml5: true,
        svgRemoveXlink: true,
        header: page.view === 'page' ? 'auto' : 'none',
        footer: 'none',
        justifyVertically: false,
        systemMaxPerPage: 0,
        unit: 9,
        lyricTopMinMargin: 2,
        spacingStaff: 10,
        spacingSystem: 12,
        mnumInterval: 0,
        condense: 'none',
        transposeSelectedOnly: false,
      };
      if (page.view === 'page') {
        tk.setOptions({
          ...common,
          pageWidth: Math.round(mm.w * 10),
          pageHeight: Math.round(mm.h * 10),
          pageMarginLeft: 150,
          pageMarginRight: 150,
          pageMarginTop: 150,
          pageMarginBottom: 150,
          adjustPageHeight: false,
          breaks: 'auto',
        });
      } else {
        tk.setOptions({
          ...common,
          pageWidth: 60000,
          pageHeight: 60000,
          pageMarginLeft: 50,
          pageMarginRight: 50,
          pageMarginTop: 50,
          pageMarginBottom: 50,
          adjustPageHeight: true,
          adjustPageWidth: true,
          breaks: 'none',
        });
      }
      if (!tk.loadData(mei)) throw new Error('Engraving failed: ' + tk.getLog());
      const pages: string[] = [];
      const n = tk.getPageCount();
      for (let i = 1; i <= n; i++) pages.push(drawTempoNotes(tk.renderToSVG(i)));
      return { pages, widthMm: mm.w, heightMm: mm.h };
    },
  };
}

/**
 * Draw the note symbol of tempo marks ("♩ = 120") as plain shapes in front of the text. Verovio would use an
 * embedded web font for it, which PDF export cannot use.
 */
export function drawTempoNotes(svg: string): string {
  return svg.replace(
    /(class="tempo([^"]*)">\s*)<text x="(-?[\d.]+)" y="(-?[\d.]+)"([\s\S]{0,600}?font-size="(\d+)px">)/g,
    (_m, pre: string, cls: string, xs: string, ys: string, rest: string, fs: string) => {
      const x = parseFloat(xs);
      const y = parseFloat(ys);
      const em = parseFloat(fs) || 405;
      const cx = x + 0.3 * em;
      const cy = y - 0.13 * em;
      const rx = 0.27 * em;
      const ry = 0.19 * em;
      const stemX = cx + rx * 0.82;
      const shapes =
        `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" transform="rotate(-20 ${cx.toFixed(1)} ${cy.toFixed(1)})" fill="currentColor"/>` +
        `<rect x="${(stemX - 0.045 * em).toFixed(1)}" y="${(y - 1.05 * em).toFixed(1)}" width="${(0.045 * em).toFixed(1)}" height="${(0.92 * em).toFixed(1)}" fill="currentColor"/>` +
        (cls.includes('dotted') ? `<circle cx="${(cx + 0.55 * em).toFixed(1)}" cy="${(cy - 0.02 * em).toFixed(1)}" r="${(0.06 * em).toFixed(1)}" fill="currentColor"/>` : '');
      return `${pre}<g class="tempo-note">${shapes}</g><text x="${xs}" y="${ys}"${rest}`;
    },
  );
}
