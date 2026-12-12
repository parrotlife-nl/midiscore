/**
 * Types of the profile files (Profiles proposal §4–§6). Field names follow the JSON exactly (MIDI Guide's CSV columns,
 * snake_case elsewhere) so Python and TypeScript read the same files; the schemas in profiles/schemas/ are the contract.
 */

/** One MIDI Guide CC/NRPN row, without its manufacturer and device columns (they sit on the profile). */
export interface MidiGuideControl {
  section?: string;
  parameter_name: string;
  parameter_description?: string;
  cc_msb?: number;
  cc_lsb?: number;
  cc_min_value?: number;
  cc_max_value?: number;
  cc_default_value?: number;
  nrpn_msb?: number;
  nrpn_lsb?: number;
  nrpn_min_value?: number;
  nrpn_max_value?: number;
  nrpn_default_value?: number;
  orientation?: string;
  notes?: string;
  usage?: string;
}

/** One MIDI Guide note row (`.triggers.csv`), without manufacturer and device. */
export interface MidiGuideTrigger {
  section?: string;
  sound_name: string;
  sound_description?: string;
  midi_channel?: number;
  note_number_min_value?: number;
  note_number_max_value?: number;
  note_number_default_value?: number;
  comments?: string;
  velocity_usage?: string;
}

export type VerificationStatus = 'hardware' | 'documentation' | 'community' | 'untested';
export type DeviceType = 'drum_machine' | 'synth' | 'groovebox' | 'sampler' | 'other';
export type StorageItemType = 'sound' | 'program' | 'kit' | 'pattern' | 'song' | 'project' | 'system';
export type NoteRange = [number, number];

export interface DeviceIdentity {
  id: string;
  manufacturer: string;
  model: string;
  sysex_manufacturer_id?: number[];
  sysex_model_id?: number[];
  identity_reply?: string;
  firmware?: string;
}

export interface ExtensionVoice {
  name?: string;
  trigger?: string;
  note?: number;
  controls?: string[];
}

export interface CcType {
  type: 'level' | 'offset' | 'choice' | 'switch';
  centre?: number;
  positions?: Record<string, NoteRange>;
}

export interface ProfileEngine {
  device_type?: DeviceType;
  pitch_mode?: 'fixed' | 'melodic';
  polyphony?: number;
  multitimbral_parts?: number;
  note_range?: NoteRange;
  registers?: Partial<Record<'low' | 'mid' | 'high', NoteRange>>;
  default_register?: 'low' | 'mid' | 'high';
  clock_sync?: boolean;
  accent_velocity?: number;
  velocity_response?: 'loudness' | 'accent' | 'program' | 'none';
  /** Keyed by MIDI Guide control reference. */
  cc_types?: Record<string, CcType>;
}

export interface ProfileSequencer {
  pattern_steps?: [number, number];
  step_resolutions?: ('4th' | '8th' | '8th_triplet' | '16th' | '16th_triplet' | '32nd')[];
  patterns?: number;
  tracks?: number;
}

export interface ProfileStorage {
  routes?: { type: 'sysex' | 'files' | 'receive_only'; items: StorageItemType[]; level: 'keep' | 'read'; notes?: string[] }[];
  item_types?: { type: StorageItemType; banks?: string[]; slots?: number; slot_naming?: string }[];
  checklist?: string[];
}

export interface ProfileTiming {
  follow_clock?: string;
  send_notes?: string;
  ports?: string;
  hints?: string[];
}

export interface ProfileSource {
  about: string;
  source: string;
  status: VerificationStatus;
}

/** A `.mtdevice` file: an extension, or an override of MIDI Guide rows with its upstream pull request. */
export interface DeviceExtension {
  app: 'miditools';
  kind: 'device-extension' | 'device-override';
  schemaVersion: 1;
  created?: string;
  upstream?: string;
  identity: DeviceIdentity;
  voices?: Record<string, ExtensionVoice>;
  engine?: ProfileEngine;
  sequencer?: ProfileSequencer;
  storage?: ProfileStorage;
  timing?: ProfileTiming;
  sources?: ProfileSource[];
  notes?: string[];
  controls?: MidiGuideControl[];
  triggers?: MidiGuideTrigger[];
}

export interface VoiceControl {
  name: string;
  cc?: number;
  nrpn?: [number, number];
}

export interface ResolvedVoice {
  name: string;
  /** The note this voice plays; null for a melodic voice. */
  note: number | null;
  channel?: number;
  controls: VoiceControl[];
}

export interface ProgramName {
  program: number;
  name: string;
  family?: string;
}

/** The merged view every tool reads, published at /data/profiles/<version>/<id>.json. */
export interface DeviceProfile {
  app: 'miditools';
  kind: 'device-profile';
  schemaVersion: 1;
  id: string;
  manufacturer: string;
  model: string;
  identity: DeviceIdentity;
  controls: MidiGuideControl[];
  triggers: MidiGuideTrigger[];
  programs?: ProgramName[];
  voices: Record<string, ResolvedVoice>;
  engine?: ProfileEngine;
  sequencer?: ProfileSequencer;
  storage?: ProfileStorage;
  timing?: ProfileTiming;
  sources: ProfileSource[];
  notes: string[];
  base: { midi_guide: MidiGuidePin | null; overrides: string[] };
  /** Every work the data comes from, with its licence: CC BY-SA 4.0 requires it to travel with the data. */
  attribution: Attribution[];
}

/** Creator, licence, link and what was changed, as CC BY-SA 4.0 §3(a) asks of shared adapted material. */
export interface Attribution {
  work: string;
  creator: string;
  licence: string;
  licence_url: string;
  source: string;
  changes: string;
  /** The licence text, published next to the data. */
  notice?: string;
}

export interface MidiGuidePin {
  repository: string;
  commit: string;
  /** manufacturer/device, without .csv */
  path: string;
}

/** One entry of /data/profiles/<version>/index.json: enough to browse and pick a device without loading it. */
export interface ProfileIndexEntry {
  id: string;
  manufacturer: string;
  model: string;
  device_type?: DeviceType;
  file: string;
  known: { notes: boolean; controls: boolean; voices: boolean; engine: boolean; sequencer: boolean; storage: boolean; timing: boolean };
  todo: number;
  /** Statuses its facts carry, strongest first; absent when no fact states one. */
  verification?: VerificationStatus[];
}

export interface ProfileIndex {
  app: 'miditools';
  kind: 'device-profile-index';
  schemaVersion: 1;
  version: string;
  profiles: ProfileIndexEntry[];
  attribution: Attribution[];
}
