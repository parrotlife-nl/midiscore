/** PDF export (proposal §5.7): each engraved page → svg2pdf → jsPDF page; page numbers added here. */
import { jsPDF } from 'jspdf';
import 'svg2pdf.js';
import type { Engraving } from '../engrave/engraver';

export async function exportPdf(eng: Engraving, title: string): Promise<Blob> {
  const w = eng.widthMm;
  const h = eng.heightMm;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [w, h], compress: true });
  doc.setProperties({ title, creator: 'Miditools Score' });
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;visibility:hidden';
  document.body.appendChild(host);
  try {
    for (let i = 0; i < eng.pages.length; i++) {
      if (i > 0) doc.addPage([w, h], 'portrait');
      host.innerHTML = eng.pages[i];
      const svg = host.querySelector('svg') as SVGSVGElement;
      // Verovio's embedded @font-face is only needed on screen; glyphs are paths.
      svg.querySelectorAll('style').forEach((s) => {
        if (s.textContent?.includes('@font-face')) s.remove();
      });
      // svg2pdf does not apply the SVG default of 100% to a nested <svg> without size; make it explicit.
      const vb = svg.viewBox.baseVal;
      svg.setAttribute('width', String(vb.width));
      svg.setAttribute('height', String(vb.height));
      svg.querySelectorAll('svg').forEach((inner) => {
        if (!inner.getAttribute('width')) inner.setAttribute('width', String(vb.width));
        if (!inner.getAttribute('height')) inner.setAttribute('height', String(vb.height));
      });
      await doc.svg(svg, { x: 0, y: 0, width: w, height: h });
      if (eng.pages.length > 1) {
        doc.setFont('times', 'normal');
        doc.setFontSize(10);
        doc.text(String(i + 1), w / 2, h - 8, { align: 'center' });
      }
    }
  } finally {
    host.remove();
  }
  return doc.output('blob');
}
