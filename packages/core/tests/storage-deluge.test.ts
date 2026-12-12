import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchStorageFile, storageFilePath, validateExtension, type FileStorageRecipe } from '../src/index';

// File names are the examples of the Deluge Official Guidebook OS 4.1.0 (PDF pp. 18, 30, 157).
const extension = JSON.parse(readFileSync(join(__dirname, '../../../profiles/extensions/Synthstrom/Deluge.mtdevice'), 'utf8'));
const recipes = extension.storage.routes[0].file_storage_recipes as Record<'sound' | 'kit' | 'song', FileStorageRecipe>;

describe('Synthstrom Deluge file storage recipes', () => {
  test('the profile validates', () => {
    expect(() => validateExtension(extension)).not.toThrow();
  });

  test('the documented files match their slots', () => {
    expect(matchStorageFile(recipes.sound, 'SYNTHS/SYNT171A.XML')).toEqual({ slot: 171 });
    expect(matchStorageFile(recipes.kit, 'KITS/KIT000A.XML')).toEqual({ slot: 0 });
    expect(matchStorageFile(recipes.song, 'SONGS/SONG100.XML')).toEqual({ slot: 100 });
    expect(matchStorageFile(recipes.sound, '/synths/synt171.xml')).toEqual({ slot: 171 });
  });

  test('other files on the card are not items of the recipe', () => {
    expect(matchStorageFile(recipes.sound, 'KITS/KIT000A.XML')).toBeNull();
    expect(matchStorageFile(recipes.sound, 'SYNTHS/000 Rich Saw Bass.XML')).toBeNull();
    expect(matchStorageFile(recipes.song, 'SONGS/SONG100/kick.wav')).toBeNull();
    expect(matchStorageFile(recipes.song, 'Deluge+firmware+V4p0p1.bin')).toBeNull();
  });

  test('a path cannot be filled from a recipe that leaves the letter open', () => {
    expect(() => storageFilePath(recipes.sound, { slot: 171 })).toThrow(/\*/);
    expect(storageFilePath({ ...recipes.sound, file: 'SYNT{slot:3}.XML' }, { slot: 7 })).toBe('SYNTHS/SYNT007.XML');
  });
});
