// Public API of @miditools/notation: score model, transcription, engraving and MusicXML (Core spec §3).
export * from './model/score';
export * from './model/settings';
export * from './transcribe/transcribe';
export * from './transcribe/accidentals';
export * from './transcribe/beams';
export * from './transcribe/clef';
export * from './transcribe/notate';
export * from './transcribe/summary';
export * from './transcribe/keychanges';
export * from './transcribe/tempoestimate';
export * from './engrave/engraver';
export * from './engrave/mei';
export * from './engrave/verovio-browser';
export * from './musicxml/export';
export * from './musicxml/import';
export * from './export/midi';
export * from './playback/perform';
