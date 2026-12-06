/**
 * Help card shown on hover (third level of the hover family, components/ui/HoverTip.tsx).
 *
 * The content is passed in by the caller (it comes from the doc site's entry for the control), so the
 * component itself calls no API and reads no store, which keeps it usable in the public share view.
 */

export interface HoverHelp {
  /** Name of the control or setting. */
  title: string;
  /** Two lines at most, written as when to choose it. */
  summary: string;
  /** Silent looping clip (video file URL), shown muted and inline. */
  loopSrc?: string;
  /** Still frame of the loop: poster while it loads, and the only image under reduced motion. */
  posterSrc?: string;
  /** Doc page opened by "Read more" (new tab). */
  href?: string;
}
