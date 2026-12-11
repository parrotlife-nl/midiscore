/** Saved recipes in browser storage (Core spec §4.7): one versioned record; another version is not loaded. */
import { storeGet, storePut } from '@miditools/core';
import type { Recipe } from '../types';
import { checkRecipe } from './recipe';

const DB = 'miditools-toolbox';
const STORE = 'toolbox';
const KEY = 'recipes';
const VERSION = 1;

export interface Loaded {
  recipes: Recipe[];
  /** Why saved recipes were not loaded, for a notice. */
  notice?: string;
}

export async function loadRecipes(): Promise<Loaded> {
  let json: string | undefined;
  try {
    json = await storeGet(DB, STORE, KEY);
  } catch {
    return { recipes: [], notice: 'Browser storage is unavailable (private window?): recipes are kept until you close the page. Export them to keep them.' };
  }
  if (!json) return { recipes: [] };
  try {
    const data = JSON.parse(json) as { schemaVersion?: unknown; recipes?: unknown };
    if (data.schemaVersion !== VERSION) return { recipes: [], notice: `Saved recipes have storage version ${JSON.stringify(data.schemaVersion)}; this Toolbox reads version ${VERSION} only, so they were not loaded.` };
    const recipes = Array.isArray(data.recipes) ? data.recipes : [];
    const ok: Recipe[] = [];
    const bad: string[] = [];
    for (const r of recipes) {
      try {
        checkRecipe(r);
        ok.push(r);
      } catch (e) {
        bad.push((e as Error).message);
      }
    }
    return { recipes: ok, ...(bad.length ? { notice: `${bad.length} saved recipe(s) not loaded: ${bad.join('; ')}` } : {}) };
  } catch {
    return { recipes: [], notice: 'Saved recipes could not be read.' };
  }
}

export async function saveRecipes(recipes: Recipe[]): Promise<void> {
  await storePut(DB, STORE, KEY, JSON.stringify({ schemaVersion: VERSION, recipes }));
}
