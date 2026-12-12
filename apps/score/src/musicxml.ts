/**
 * Opening MusicXML (proposal §5.8): `.musicxml` text or compressed `.mxl`. Goes straight into the score model, with
 * no raw recording, through notation's reader, which reports what it kept as written or left out. JSZip is imported
 * on demand so the page loads without it.
 */
import { importMusicXmlReport, type MusicXmlImport } from '@miditools/notation';

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;

export function isMusicXml(name: string, b: Uint8Array): boolean {
  return /\.(musicxml|mxl|xml)$/i.test(name) || isZip(b);
}

/** The score in a MusicXML file and the import report; throws with a plain message when it cannot be read. */
export async function readMusicXml(b: Uint8Array): Promise<MusicXmlImport> {
  const xml = isZip(b) ? await unpackMxl(b) : new TextDecoder().decode(b);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This is not a MusicXML file: it is not well-formed XML.');
  if (doc.documentElement.localName === 'score-timewise') throw new Error('This MusicXML file is timewise; Score reads partwise MusicXML, which is what editors export.');
  if (doc.documentElement.localName !== 'score-partwise') throw new Error('This is not a MusicXML score.');
  return importMusicXmlReport(xml);
}

/** A compressed MusicXML file is a ZIP whose META-INF/container.xml names the score inside. */
async function unpackMxl(b: Uint8Array): Promise<string> {
  const { default: JSZip } = await import('jszip');
  let zip: InstanceType<typeof JSZip>;
  try {
    zip = await JSZip.loadAsync(b);
  } catch {
    throw new Error('This compressed MusicXML file is damaged: it is not a readable ZIP.');
  }
  const container = await zip.file('META-INF/container.xml')?.async('string');
  const path = container ? new DOMParser().parseFromString(container, 'application/xml').querySelector('rootfile')?.getAttribute('full-path') : undefined;
  const entry = (path && zip.file(path)) || zip.file(/^[^/]+\.(musicxml|xml)$/i).find((f) => !f.name.startsWith('META-INF'));
  if (!entry) throw new Error('This compressed MusicXML file holds no score.');
  return entry.async('string');
}
