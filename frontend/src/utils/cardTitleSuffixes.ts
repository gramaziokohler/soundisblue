/**
 * Tells sound cards of one scene apart when several show the same title (three "crowd murmur"). Pure: the suffix
 * is drawn after the shown title only, the stored name never changes.
 */

import { SCENE_PANEL_LIST } from '@/utils/constants';

export interface TitleSuffixInput {
  /** The card's own name ('' for a card with no name of its own: it is never suffixed). */
  name: string;
  /** What tells this card apart: its linked object's name, else its zone / group name. */
  hint?: string;
}

const sameTitle = (name: string) => name.trim().toLowerCase();

/**
 * One suffix per card, same order. A card whose title is shared gets ` · <hint>` when its hint makes the title unique;
 * the rest of a repeated title (no hint, or hints that collide) are numbered: the first keeps the plain title, then
 * ` 2`, ` 3`. A title used once gets ''.
 */
export function repeatedTitleSuffixes(cards: readonly TitleSuffixInput[]): string[] {
  const uses = new Map<string, number>();
  for (const card of cards) {
    const key = sameTitle(card.name);
    if (key) uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  const isRepeated = (card: TitleSuffixInput) => (uses.get(sameTitle(card.name)) ?? 0) > 1;

  const withHint = cards.map((card) => {
    const hint = card.hint?.trim();
    return isRepeated(card) && hint ? `${SCENE_PANEL_LIST.TITLE_HINT_SEPARATOR}${hint}` : '';
  });
  const hintedTitleUses = new Map<string, number>();
  cards.forEach((card, i) => {
    if (!withHint[i]) return;
    const title = sameTitle(card.name) + withHint[i].toLowerCase();
    hintedTitleUses.set(title, (hintedTitleUses.get(title) ?? 0) + 1);
  });

  const numbered = new Map<string, number>();
  return cards.map((card, i) => {
    if (!isRepeated(card)) return '';
    if (withHint[i] && hintedTitleUses.get(sameTitle(card.name) + withHint[i].toLowerCase()) === 1) return withHint[i];
    const key = sameTitle(card.name);
    const n = (numbered.get(key) ?? 0) + 1;
    numbered.set(key, n);
    return n === 1 ? '' : ` ${n}`;
  });
}
