/** Pure split of a hover-tip label into a bold title and a normal-weight body (components/ui/HoverTip.tsx). */

import { HOVER_TIP } from '@/utils/constants';

export interface TipText {
  /** Shown bold; '' when the whole text is body. */
  title: string;
  /** Shown in normal weight; '' when the whole text is the title. */
  body: string;
}

const COLON_THEN_SPACE = /:\s/;
const SENTENCE_END = /[.!?]\s/;
const HAS_LETTER = /[A-Za-zÀ-ɏ]/;

/**
 * Many tips are whole sentences, not names: only a name or a lead-in is bold.
 *   1. a lead-in ending in a colon within `TITLE_MAX_CHARS`, followed by a space ("How busy it is: how often…")
 *      → the lead-in (colon included) is the title;
 *   2. several lines whose first line is short → the first line is the title;
 *   3. a short text → all title (a real label such as "Reset zoom");
 *   4. anything else → all body.
 * "Ctrl+Z", "12:30", "1:2" and urls have no colon followed by a space, and a lead-in with no letter
 * ("12: …") or spanning a sentence end is not a title.
 */
export function splitTipLabel(label: string): TipText {
  const text = label.trim();
  const max = HOVER_TIP.TITLE_MAX_CHARS;
  if (!text) return { title: '', body: '' };

  const colon = COLON_THEN_SPACE.exec(text);
  if (colon) {
    const lead = text.slice(0, colon.index + 1);
    const rest = text.slice(colon.index + 1).trim();
    if (rest && lead.length <= max && !lead.includes('\n') && HAS_LETTER.test(lead) && !SENTENCE_END.test(lead)) {
      return { title: lead, body: rest };
    }
  }

  const newline = text.indexOf('\n');
  if (newline !== -1) {
    const first = text.slice(0, newline).trim();
    if (first.length <= max) return { title: first, body: text.slice(newline + 1).trim() };
    return { title: '', body: text };
  }

  return text.length <= max ? { title: text, body: '' } : { title: '', body: text };
}
