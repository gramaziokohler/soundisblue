'use client';

/** The one hover family: a label, a label with its shortcut keycaps, or a help card with a looping image, two lines and a docs link. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ShortcutKeys } from '@/components/ui/ShortcutKeys';
import { toAriaKeyShortcuts } from '@/utils/platform';
import { computeTipPosition, type TipPosition } from '@/utils/hoverTipPlacement';
import { HOVER_TIP, KEYBOARD_SHORTCUTS, type ShortcutDef, type ShortcutId } from '@/utils/constants';
import type { HoverHelp } from '@/types';

interface HoverTipProps {
  /** Level 1: the action name (also the accessible name of icon-only triggers, set by the caller). */
  label: string;
  /** Level 2: keycaps after the label (Ctrl on Windows, the Mac glyphs on macOS). */
  shortcut?: ShortcutId;
  /** Replaces the hint line, e.g. why the action is disabled. */
  note?: string;
  /** Level 3: loop, title, two lines and a docs link. Replaces the label. */
  help?: HoverHelp;
  children: ReactNode;
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Only a real mouse hovers: a touch or pen press must not open a tip that blocks the click. */
const isMouse = (e: PointerEvent) => e.pointerType === 'mouse';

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
 * affects layout. It calls no API and reads no store: the help content comes in as props.
 */
export function HoverTip({ label, shortcut, note, help, children }: HoverTipProps) {
  const def: ShortcutDef | undefined = shortcut ? KEYBOARD_SHORTCUTS[shortcut] : undefined;
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TipPosition | null>(null);

  const clearTimers = () => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    showTimerRef.current = null;
    hideTimerRef.current = null;
  };

  const show = useCallback(() => {
    clearTimers();
    showTimerRef.current = window.setTimeout(() => setOpen(true), HOVER_TIP.SHOW_DELAY_MS);
  }, []);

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
    // Entering from the help card (a React child through the portal) lands here too: keep it open.
    if (open) { clearTimers(); return; }
    show();
  };
  const onPointerLeave = (e: PointerEvent) => {
    if (!isMouse(e)) return;
    if (help && open) hideSoon();
    else hide();
  };
  const onBlur = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && tipRef.current?.contains(e.relatedTarget)) return;
    hide();
  };

  const secondary = note ?? def?.hint;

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
      {children}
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
                <span className="hover-tip__label">{label}</span>
                {def && <ShortcutKeys keys={def.keys} altKeys={def.altKeys} />}
              </div>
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

/** HoverTip when `label` is set, otherwise renders children unchanged. */
export function OptionalHoverTip({ label, children, ...rest }: OptionalHoverTipProps) {
  return label ? <HoverTip label={label} {...rest}>{children}</HoverTip> : <>{children}</>;
}

/** aria-keyshortcuts value for a shortcut id (undefined when none). */
export function ariaKeyShortcuts(shortcut: ShortcutId | undefined): string | undefined {
  return shortcut ? toAriaKeyShortcuts(KEYBOARD_SHORTCUTS[shortcut].keys) : undefined;
}
