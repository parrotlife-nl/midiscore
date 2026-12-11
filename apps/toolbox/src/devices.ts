/**
 * Device profiles for a page or the batch worker: loaded by id before a run, then handed to steps as their context
 * (operations never fetch). General MIDI is bundled, so it is always there.
 */
import { GENERAL_MIDI_ID, generalMidi, profileLoader, type DeviceProfile, type ProfileLoader } from '@miditools/core';
import { getOp } from './ops';
import { devicesOf } from './ops/device';
import type { OpContext, Step } from './types';

export class ProfileCache implements OpContext {
  private loaded = new Map<string, DeviceProfile>([[GENERAL_MIDI_ID, generalMidi()]]);
  /** Why a profile could not be loaded, by id. */
  readonly failed = new Map<string, string>();

  constructor(private loader: ProfileLoader = profileLoader()) {}

  profile = (id: string): DeviceProfile | undefined => this.loaded.get(id);

  add(p: DeviceProfile): void {
    this.loaded.set(p.id, p);
    this.failed.delete(p.id);
  }

  /** Loads the profiles not loaded yet. A failure is kept in `failed`; a step naming that device then fails clearly. */
  async ensure(ids: string[]): Promise<void> {
    await Promise.all(
      ids.filter((id) => !this.loaded.has(id)).map(async (id) => {
        try {
          this.add(await this.loader.profile(id));
        } catch (e) {
          this.failed.set(id, (e as Error).message);
        }
      }),
    );
  }
}

/** Device ids the steps name. */
export const stepDevices = (steps: Step[]): string[] => devicesOf(steps, getOp);
