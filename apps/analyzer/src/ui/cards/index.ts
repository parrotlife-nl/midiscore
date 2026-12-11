/** Every card the dashboard knows, by id, in library order: the ★ cards first, then the rest of proposal §7. */
import { activityCard } from './activity';
import type { CardModule } from './card';
import { chordCard } from './chord';
import { describeCard } from './describe';
import { grooveCard } from './groove';
import { keyCard } from './key';
import { markersCard } from './markers';
import { notesCard } from './notes';
import { progressionCard } from './progression';
import { repeatsCard } from './repeats';
import { tempoCard } from './tempo';
import { timingCard } from './timing';
import { velocityCard } from './velocity';

export const CARDS: Record<string, CardModule> = Object.fromEntries(
  [tempoCard, keyCard, chordCard, notesCard, timingCard, grooveCard, repeatsCard, progressionCard, velocityCard, describeCard, activityCard, markersCard].map((c) => [c.id, c]),
);
