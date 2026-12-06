'use client';

/** The one hover family: a label, a label with its shortcut keycaps, or a help card with a looping image, two lines and a docs link. */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ShortcutKeys } from '@/components/ui/ShortcutKeys';
import { toAriaKeyShortcuts } from '@/utils/platform';
import { computeTipPosition, type TipPosition } from '@/utils/hoverTipPlacement';
import { splitTipLabel } from '@/utils/hoverTipText';
import { HOVER_TIP, KEYBOARD_SHORTCUTS, type ShortcutDef, type ShortcutId } from '@/utils/constants';
import type { HoverHelp } from '@/types';

interface HoverTipProps {
  /**
   * Level 1: the action name (also the accessible name of icon-only triggers, set by the caller). Without a
   * `note`, a sentence is split by `splitTipLabel`: "Lead-in: rest" shows the lead-in bold, a long text with
   * no lead-in shows in normal weight, a short label stays bold.
   */
  label: string;
  /** Level 2: keycaps after the label (Ctrl on Windows, the Mac glyphs on macOS). */
  shortcut?: ShortcutId;
  /** Replaces the hint line, e.g. why the action is disabled. */
  note?: string;
  /** Level 3: loop, title, two lines and a docs link. Replaces the label. */
  help?: HoverHelp;
  /** The label only repeats text the trigger cuts short (`truncate`): open the tip only while that text overflows. */
  onlyWhenTruncated?: boolean;
  children: ReactNode;
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Only a real mouse hovers: a touch or pen press must not open a tip that blocks the click. */
const isMouse = (e: PointerEvent) => e.pointerType === 'mouse';

/** Lets a tip inside another tip's trigger (a badge in a titled row) take over while the pointer is on it. */
interface ParentTipApi {
  suppress: () => void;
  release: () => void;
}
const ParentTipContext = createContext<ParentTipApi | null>(null);

/**
 * Hover / focus tip in three levels, all on one frosted surface:
 *
 *   1. label                      `<HoverTip label="Reduce">`
 *   2. label + keycaps (+ hint)   `<HoverTip label="Generate" shortcut="GENERATE">`
 *   3. help card                  `<HoverTip label="Reverb" help={{ title, summary, loopSrc, posterSrc, href }}>`
 *
 * It appears after `HOVER_TIP.SHOW_DELAY_MS`, above the trigger (below when there is no room), never over it.
 * The help card stays open while the pointer moves from the trigger onto it (it holds a link) and every
 * level closes on Escape, scroll or press. Wraps its trigger in a `display: contents` span so it never
 * affects layout. It calls no API and reads no store: the help content comes in as props. A tip nested in
 * another tip's trigger replaces the outer one while the pointer is on it (one tip at a time).
 */
export function HoverTip({ label, shortcut, note, help, onlyWhenTruncated = false, children }: HoverTipProps) {
  const def: ShortcutDef | undefined = shortcut ? KEYBOARD_SHORTCUTS[shortcut] : undefined;
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TipPosition | null>(null);
  const parentTip = useContext(ParentTipContext);
  const suppressedRef = useRef(false);

  const clearTimers = () => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    showTimerRef.current = null;
    hideTimerRef.current = null;
  };

  const show = useCallback(() => {
    clearTimers();
    // An empty label is the "no tip right now" state of OptionalHoverTip (the wrapper stays, so the trigger keeps its identity).
    if (!label || suppressedRef.current) return;
    showTimerRef.current = window.setTimeout(() => {
      const trigger = wrapperRef.current?.firstElementChild;
      if (onlyWhenTruncated && trigger && trigger.scrollWidth <= trigger.clientWidth) return;
      setOpen(true);
    }, HOVER_TIP.SHOW_DELAY_MS);
  }, [label, onlyWhenTruncated]);

  const hide = useCallback(() => {
    clearTimers();
    setOpen(false);
    setPos(null);
  }, []);

  // The help card is entered through a gap: give the pointer time to cross it.
  const hideSoon = useCallback(() => {
    clearTimers();
    hideTimerRef.current = window.setTimeout(hide, HOVER_TIP.HIDE_GRACE_MS);
  }, [hide]);

  useEffect(() => clearTimers, []);

  // A tip nested in this trigger closes this one while the pointer is on it, and hands the pointer back on leave.
  const ownApi = useMemo<ParentTipApi>(() => ({
    suppress: () => { suppressedRef.current = true; hide(); },
    release: () => { suppressedRef.current = false; show(); },
  }), [hide, show]);

  // Close on scroll, on any press outside the tip, and on Escape, so it never lingers over moved content.
  useEffect(() => {
    if (!open) return;
    const onPress = (e: Event) => {
      if (e.target instanceof Node && tipRef.current?.contains(e.target)) return; // the link inside the card
      hide();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = wrapperRef.current?.firstElementChild;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    setPos(computeTipPosition(
      trigger.getBoundingClientRect(),
      tip.getBoundingClientRect(),
      window.innerWidth,
      HOVER_TIP.OFFSET,
      HOVER_TIP.VIEWPORT_MARGIN,
    ));
  }, [open]);

  const onPointerEnter = (e: PointerEvent) => {
    if (!isMouse(e)) return;
    if (label) parentTip?.suppress();
    // Entering from the help card (a React child through the portal) lands here too: keep it open.
    if (open) { clearTimers(); return; }
    show();
  };
  const onPointerLeave = (e: PointerEvent) => {
    if (!isMouse(e)) return;
    // A nested tip that unmounted while hovered never released this one: leaving the trigger does.
    suppressedRef.current = false;
    if (label) parentTip?.release();
    if (help && open) hideSoon();
    else hide();
  };
  const onBlur = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && tipRef.current?.contains(e.relatedTarget)) return;
    hide();
  };

  const secondary = note ?? def?.hint;
  // An explicit note keeps the label whole (it is a name); otherwise a sentence is split so only its lead-in is bold.
  const { title, body } = useMemo(() => (note === undefined ? splitTipLabel(label) : { title: label, body: '' }), [label, note]);
  const inlineBody = Boolean(title && body && title.endsWith(':'));

  return (
    <span
      ref={wrapperRef}
      style={{ display: 'contents' }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      // Keyboard focus only: a mouse click also focuses the button, and the
      // tip must not reappear right after the press that dismissed it.
      onFocus={(e) => { if (e.target.matches(':focus-visible')) show(); }}
      onBlur={onBlur}
    >
      <ParentTipContext.Provider value={ownApi}>{children}</ParentTipContext.Provider>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={tipRef}
          role="tooltip"
          className={`hover-tip backdrop-blur-lg backdrop-saturate-150${help ? ' hover-tip--help' : ''}`}
          // React events cross the portal: a click on "Read more" must not reach the trigger's own handlers
          // (a toggle's label would flip its switch and cancel the link).
          onClick={(e) => e.stopPropagation()}
          style={{
            width: help ? HOVER_TIP.HELP_WIDTH : undefined,
            maxWidth: HOVER_TIP.MAX_WIDTH,
            left: pos?.left ?? 0,
            top: pos?.top ?? 0,
            visibility: pos ? 'visible' : 'hidden',
          }}
        >
          {help ? (
            <HelpCardBody help={help} shortcut={def} />
          ) : (
            <>
              <div className="hover-tip__row">
                {inlineBody ? (
                  <span className="hover-tip__text">
                    <span className="hover-tip__label">{title}</span>{' '}{body}
                  </span>
                ) : title ? (
                  <span className="hover-tip__label">{title}</span>
                ) : (
                  <span className="hover-tip__text">{body}</span>
                )}
                {def && <ShortcutKeys keys={def.keys} altKeys={def.altKeys} />}
              </div>
              {title && body && !inlineBody && <div className="hover-tip__hint">{body}</div>}
              {secondary && <div className="hover-tip__hint">{secondary}</div>}
            </>
          )}
        </div>,
        document.body,
      )}
    </span>
  );
}

/** Loop (poster only under reduced motion or without a clip), title, two-line summary and the docs link. */
function HelpCardBody({ help, shortcut }: { help: HoverHelp; shortcut?: ShortcutDef }) {
  const reduceMotion = window.matchMedia(REDUCED_MOTION_QUERY).matches;
  const playLoop = Boolean(help.loopSrc) && !reduceMotion;
  return (
    <>
      {playLoop ? (
        <video className="hover-tip__media" src={help.loopSrc} poster={help.posterSrc} autoPlay loop muted playsInline aria-hidden="true" />
      ) : help.posterSrc ? (
        // eslint-disable-next-line @next/next/no-img-element -- a still from the doc site, not a bundled asset
        <img className="hover-tip__media" src={help.posterSrc} alt="" />
      ) : null}
      <div className="hover-tip__body">
        <div className="hover-tip__row">
          <span className="hover-tip__title">{help.title}</span>
          {shortcut && <ShortcutKeys keys={shortcut.keys} altKeys={shortcut.altKeys} />}
        </div>
        <p className="hover-tip__summary line-clamp-2">{help.summary}</p>
        {help.href && (
          <a className="hover-tip__more" href={help.href} target="_blank" rel="noopener noreferrer">Read more</a>
        )}
      </div>
    </>
  );
}

interface OptionalHoverTipProps extends Omit<HoverTipProps, 'label'> {
  label?: string;
}

/**
 * HoverTip that opens only while `label` is set. The wrapper stays when it is not, so a label that comes
 * and goes (disabled reasons, conditional notes) never remounts the trigger.
 */
export function OptionalHoverTip({ label, children, ...rest }: OptionalHoverTipProps) {
  return <HoverTip label={label ?? ''} {...rest}>{children}</HoverTip>;
}

/** aria-keyshortcuts value for a shortcut id (undefined when none). */
export function ariaKeyShortcuts(shortcut: ShortcutId | undefined): string | undefined {
  return shortcut ? toAriaKeyShortcuts(KEYBOARD_SHORTCUTS[shortcut].keys) : undefined;
}
