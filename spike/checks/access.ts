import { describePorts, getAccess, hasWebMidi } from '../midi';
import type { Check } from '../types';

async function permissionState(name: string): Promise<string> {
  try {
    const s = await navigator.permissions.query({ name } as unknown as PermissionDescriptor);
    return s.state;
  } catch (e) {
    return `unsupported (${(e as Error).name})`;
  }
}

export const access: Check = {
  id: 'webMidi',
  num: '2',
  title: 'Web MIDI available',
  about: 'Whether this browser lets the page use MIDI at all, and which ports it sees. On the isolated page this answers "does Web MIDI work under cross-origin isolation".',
  needs: 'midi',
  hint: 'Your browser may ask for permission to use MIDI devices: allow it. Firefox may ask to install a small "site permission" add-on: allow that too.',
  async run() {
    const present = hasWebMidi();
    const before = present ? await permissionState('midi') : 'n/a';
    let error: { name: string; message: string } | null = null;
    let ports: ReturnType<typeof describePorts> | null = null;
    const t0 = performance.now();
    if (present) {
      try {
        ports = describePorts(await getAccess(false));
      } catch (e) {
        error = { name: (e as Error).name, message: (e as Error).message };
      }
    }
    const data = {
      requestMIDIAccessPresent: present,
      permissionBefore: before,
      permissionAfter: present ? await permissionState('midi') : 'n/a',
      granted: ports !== null,
      requestMs: Math.round(performance.now() - t0),
      error,
      inputs: ports?.inputs ?? [],
      outputs: ports?.outputs ?? [],
    };
    const list = (p: { name: string }[]) => (p.length ? p.map((x) => x.name).join(', ') : 'none');
    return {
      data,
      rows: [
        { label: 'Web MIDI in this browser', value: present ? 'yes' : 'no', explain: 'Without it, only file-based tools (Toolbox, browsing Profiles) work here.' },
        {
          label: 'Access',
          value: data.granted ? 'granted' : error ? `refused: ${error.name}` : 'not requested',
          explain: error ? error.message : 'The page may talk to MIDI ports (without SysEx).',
        },
        { label: 'Inputs', value: list(data.inputs), explain: 'MIDI ports the page can listen to.' },
        { label: 'Outputs', value: list(data.outputs), explain: 'MIDI ports the page can send to.' },
      ],
    };
  },
};
