// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { run, file } from '../../../tests/helpers';
import { exportMusicXml } from '../src/musicxml/export';
import { importMusicXml, importMusicXmlReport } from '../src/musicxml/import';

// Written by hand the way other editors write: layout, a tempo mark, a repeat, a fermata, a lyric, a transposition.
const FOREIGN = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <print new-system="yes"/>
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>
        <transpose><diatonic>0</diatonic><chromatic>0</chromatic></transpose><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction placement="above"><direction-type><words>Allegro</words></direction-type></direction>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><stem>up</stem>
        <lyric number="1"><syllabic>single</syllabic><text>la</text></lyric></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type>
        <notations><fermata type="upright"/></notations></note>
      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>
    </measure>
  </part>
</score-partwise>`;

describe('MusicXML import report and extras', () => {
  test('a file from another editor: kept elements, a report of the rest, and the notes', () => {
    const { score, report } = importMusicXmlReport(FOREIGN);
    expect(report).toEqual([
      'Kept but not editable: 1 lyric line, 1 repeat sign.',
      'Not imported: 1 fermata, 1 layout instruction, 1 text direction, 1 transposition.',
    ]);
    const evs = score.parts[0]!.staves[0]!.measures[0]!.voices[0]!.events;
    expect(evs.map((e) => (e.kind === 'note' ? e.notes[0]!.pitch : null))).toEqual([60, 64]);
    expect(score.measures[0]!.tempo).toBe(120);
    expect(evs[0]!.extras).toEqual([{ format: 'musicxml', element: 'lyric', xml: '<lyric number="1"><syllabic>single</syllabic><text>la</text></lyric>' }]);
  });

  test('kept elements are written back where they belong', () => {
    const xml = exportMusicXml(importMusicXml(FOREIGN));
    expect(xml).toContain('<lyric number="1"><syllabic>single</syllabic><text>la</text></lyric></note>');
    expect(xml).toContain('<repeat direction="backward"/></barline>');
    // The kept repeat barline replaces nothing: the score's own end barline is written once.
    expect(xml.match(/<barline/g)).toHaveLength(2);
  });

  test('a plain final barline is the score\'s end barline, not an extra', () => {
    const plain = FOREIGN.replace('<repeat direction="backward"/>', '');
    expect(importMusicXmlReport(plain).report[0]).toBe('Kept but not editable: 1 lyric line.');
  });

  test('a metronome mark without a sound tempo is reported, since its tempo is not read', () => {
    const bare = FOREIGN.replace('<sound tempo="120"/>', '');
    expect(importMusicXmlReport(bare).report[1]).toContain('1 metronome mark');
  });

  test.each([
    ['bass', () => run(file(F.bassline())).score],
    ['drums', () => run(file(F.drumLoop())).score],
    ['swing', () => run(file(F.swingMelody())).score],
    ['6/8', () => run(file(F.sixEight()), { meter: { count: 6, unit: 8 } }).score],
    ['triplets', () => run(file(F.triplets())).score],
  ])('Score\'s own file (%s) imports with an empty report', (_n, make) => {
    expect(importMusicXmlReport(exportMusicXml(make())).report).toEqual([]);
  });

  test('lyrics and barlines land in the same place after import, export and import again', () => {
    const where = (xml: string) => {
      const sc = importMusicXml(xml);
      return sc.parts.flatMap((p) =>
        p.staves.flatMap((st, k) =>
          st.measures.flatMap((m, mi) => [
            ...(m.extras ?? []).map((x) => ['bar', k, mi, x.xml]),
            ...m.voices[0]!.events.flatMap((e, ei) => (e.extras ?? []).map((x) => ['event', k, mi, ei, x.xml])),
          ]),
        ),
      );
    };
    const first = where(FOREIGN);
    expect(first).toEqual([
      ['bar', 0, 0, '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>'],
      ['event', 0, 0, 0, '<lyric number="1"><syllabic>single</syllabic><text>la</text></lyric>'],
    ]);
    const again = exportMusicXml(importMusicXml(exportMusicXml(importMusicXml(FOREIGN))));
    expect(where(again)).toEqual(first);
  });
});

const bar = (notes: string, attrs = '') => `<?xml version="1.0"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"${attrs}><attributes><divisions>6</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>${notes}</measure></part></score-partwise>`;
const note = (dur: number, type: string, extra = '') => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>${dur}</duration><type>${type}</type>${extra}</note>`;

describe('MusicXML import flags problems in the file', () => {
  test('a full bar, with a dotted note and a triplet, has no problems', () => {
    const tm = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
    const xml = bar(note(9, 'quarter', '<dot/>') + note(3, 'eighth') + [1, 2, 3].map(() => note(2, 'eighth', tm)).join(''));
    expect(importMusicXmlReport(xml).report).toEqual([]);
  });

  test('overfull and underfull bars are named with their number and part', () => {
    expect(importMusicXmlReport(bar(note(6, 'quarter').repeat(4))).report).toEqual(['Bar 1 of Piano is overfull: 4 beats in a 3/4 bar.']);
    expect(importMusicXmlReport(bar(note(6, 'quarter').repeat(2))).report).toEqual(['Bar 1 of Piano is underfull: 2 beats in a 3/4 bar.']);
  });

  test('a pickup bar marked implicit is not underfull', () => {
    expect(importMusicXmlReport(bar(note(6, 'quarter'), ' implicit="yes"')).report).toEqual([]);
  });

  test('a duration that does not match the written type is flagged', () => {
    expect(importMusicXmlReport(bar(note(9, 'quarter') + note(9, 'quarter'))).report).toEqual(['Bar 1 of Piano: 2 notes last longer or shorter than their written value.']);
  });
});

describe('MusicXML import report wording', () => {
  const part = (body: string) => `<?xml version="1.0"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
<part id="P1">${body}</part></score-partwise>`;
  const m = (n: number, inner: string) => `<measure number="${n}">${n === 1 ? '<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>' : ''}${inner}</measure>`;
  const n = (extra = '', notations = '') => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${notations ? `<notations>${notations}</notations>` : ''}${extra}</note>`;
  const ly = (num: number, t: string) => `<lyric number="${num}"><text>${t}</text></lyric>`;

  test('counts lyric lines, not syllables, and endings, repeats and other barlines apart', () => {
    const xml = part(
      m(1, '<barline location="left"><ending number="1" type="start"/></barline>' + n(ly(1, 'a') + ly(2, 'b'))) +
        m(2, n(ly(1, 'c') + ly(2, 'd')) + '<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>') +
        m(3, '<barline location="left"><ending number="2" type="start"/></barline>' + n(ly(1, 'e')) + '<barline location="right"><bar-style>light-light</bar-style></barline>') +
        m(4, n()),
    );
    expect(importMusicXmlReport(xml).report).toEqual(['Kept but not editable: 2 lyric lines, 2 repeat endings, 1 repeat sign, 1 special barline.']);
  });

  test('plural names sorted by count, and unnamed elements as other markings', () => {
    const xml = part(m(1, n('', '<fermata/><fermata/><arpeggiate/><fermata/>') + '<bookmark id="b"/><link href="x"/>'));
    expect(importMusicXmlReport(xml).report).toEqual(['Not imported: 3 fermatas, 1 arpeggio, 2 other markings (bookmark, link).']);
  });

  test('a single mismatch reads in the singular', () => {
    const xml = part(m(1, '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>half</type></note>'));
    expect(importMusicXmlReport(xml).report).toEqual(['Bar 1 of Voice: a note lasts longer or shorter than its written value.']);
  });
});

