import type { Check } from '../types';

/** Feature detection only: nothing here prompts or touches files. */
function detect(): Record<string, boolean> {
  const w = window as unknown as Record<string, unknown>;
  const div = document.createElement('div');
  return {
    fileApi: typeof File === 'function' && typeof FileReader === 'function' && typeof Blob === 'function',
    fileText: typeof Blob === 'function' && typeof Blob.prototype.text === 'function',
    dragAndDrop: 'draggable' in div && 'ondrop' in div && typeof DataTransfer === 'function',
    blobDownload: typeof URL.createObjectURL === 'function' && 'download' in document.createElement('a'),
    showDirectoryPicker: typeof w.showDirectoryPicker === 'function',
    showOpenFilePicker: typeof w.showOpenFilePicker === 'function',
    showSaveFilePicker: typeof w.showSaveFilePicker === 'function',
    webkitdirectoryInput: 'webkitdirectory' in document.createElement('input'),
    originPrivateFileSystem: typeof navigator.storage?.getDirectory === 'function',
    compressionStream: typeof w.CompressionStream === 'function',
    decompressionStream: typeof w.DecompressionStream === 'function',
    webWorkers: typeof Worker === 'function',
    indexedDB: typeof indexedDB !== 'undefined',
    webAudio: typeof w.AudioContext === 'function' || typeof w.webkitAudioContext === 'function',
    audioOutputTimestamp: typeof (w.AudioContext as { prototype?: { getOutputTimestamp?: unknown } } | undefined)?.prototype?.getOutputTimestamp === 'function',
    webMidi: 'requestMIDIAccess' in navigator,
    sharedArrayBuffer: typeof w.SharedArrayBuffer === 'function',
    offscreenCanvas: typeof w.OffscreenCanvas === 'function',
    clipboardWrite: typeof navigator.clipboard?.writeText === 'function',
  };
}

// Plain names and why a tool cares, so the table reads without the spec at hand.
const NAMES: Record<string, [string, string]> = {
  fileApi: ['Open files', 'Read MIDI and SysEx files you pick or drop.'],
  dragAndDrop: ['Drag and drop', 'Drop files onto a tool.'],
  blobDownload: ['Save as download', 'Fallback for saving results when there is no save dialog.'],
  showDirectoryPicker: ['Folder picker', 'Work on a whole folder of files at once.'],
  compressionStream: ['Zip without extras', 'Pack and unpack archives with the browser alone.'],
  webWorkers: ['Background workers', 'Heavy file work without freezing the page; steady clock refill.'],
  indexedDB: ['Local database', 'The shelf and settings kept between visits.'],
  webAudio: ['Web Audio', 'Preview sounds and metronome clicks.'],
  webMidi: ['Web MIDI', 'Talk to instruments; Safari has none, so live tools need another browser.'],
};

export const capabilities: Check = {
  id: 'capabilities',
  num: '8',
  title: 'What this browser supports',
  about: 'A list of the browser features the file-based tools rely on; in Safari this answers "does Toolbox work here".',
  needs: 'nothing',
  auto: true,
  async run() {
    const data = detect();
    return {
      data,
      rows: Object.entries(NAMES).map(([k, [label, explain]]) => ({ label, value: data[k] ? 'yes' : 'no', explain })),
    };
  },
};
