/** Every card the dashboard knows, by id. */
import type { CardModule } from './card';
import { chordCard } from './chord';
import { grooveCard } from './groove';
import { keyCard } from './key';
import { notesCard } from './notes';
import { repeatsCard } from './repeats';
import { tempoCard } from './tempo';
import { timingCard } from './timing';

export const CARDS: Record<string, CardModule> = Object.fromEntries(
  [tempoCard, keyCard, chordCard, notesCard, timingCard, grooveCard, repeatsCard].map((c) => [c.id, c]),
);
