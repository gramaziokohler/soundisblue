'use client';

/**
 * MaterialSelect
 *
 * Acoustic material dropdown built on `CardSelect`. The trigger shows the assigned material with a
 * colour badge; the opened popover is the `MaterialList` picker (search, categories, absorption
 * curves, coefficients per band). The collapsed trigger also shows a small bars-only histogram icon;
 * clicking it scales up the full histogram from the icon's center. The histogram closes when the
 * pointer leaves it; if mouseleave is skipped (e.g. scrolling), it hides 1s after the pointer is
 * no longer over it.
 */

import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { UI_BORDER_RADIUS, MATERIAL_SELECT } from '@/utils/constants';
import { buildAbsorptionHistogramSVG, buildMiniHistogramSVG } from '@/lib/audio/utils/absorption-histogram-utils';
import { CardSelect, type CardSelectOption } from '@/components/ui/CardSelect';
import { MaterialSelectFooter } from '@/components/ui/MaterialSelectFooter';
import { MaterialList, type MaterialListItem } from '@/components/acoustics/MaterialList';

export type MaterialOption = MaterialListItem;

type MaterialSelectVariant = 'explorer' | 'resonance';

interface MaterialSelectProps {
  value: string;
  onChange: (value: string) => void;
  materials: MaterialOption[];
  materialColors: Map<string, string>;
  placeholder?: string;
  /** Label of the clear row in the menu. Defaults to `placeholder`. */
  clearLabel?: string;
  isMixed?: boolean;
  /** Layout preset — sets the trigger's max width and right-alignment defaults. */
  variant?: MaterialSelectVariant;
  /** When false, the clear / placeholder row is omitted from the menu. */
  allowClear?: boolean;
  fitContent?: boolean;
  alignRight?: boolean;
  /**
   * Show the "+ New material… / My materials" footer. A material created from
   * it is passed to `onChange`, i.e. assigned to this picker's target.
   */
  allowCustom?: boolean;
  /** Read-only: shows the assigned material, the menu never opens. */
  disabled?: boolean;
}

/** Full histogram popup dimensions (75 % of old 260×156). */
const HIST_W = 195;
const HIST_H = 117;

/** Mini icon size (px) — fits inside tree-item row height. */
const MINI_ICON_SIZE = 18;
/** Fallback hide delay when the pointer has left but mouseleave did not fire (e.g. list scroll). */
const HIST_POINTER_OFF_HIDE_MS = 1000;
/** Delay before leaving the histogram counts as leaving it (ignores the click that opened it). */
const HIST_ARM_DELAY_MS = 50;

const VARIANT_DEFAULTS: Record<MaterialSelectVariant, {
  triggerMaxWidth?: number;
  fitContent: boolean;
  alignRight: boolean;
}> = {
  explorer: {
    triggerMaxWidth: MATERIAL_SELECT.OBJECT_EXPLORER_TRIGGER_MAX_PX,
    fitContent: true,
    alignRight: true,
  },
  resonance: {
    fitContent: true,
    alignRight: true,
  },
};

function materialLabel(mat: MaterialOption): string {
  const base = `${mat.name} (${(mat.absorption * 100).toFixed(0)}%)`;
  if (mat.isShared) return `${base} · ${MATERIAL_SELECT.SHARED_TAG}`;
  if (mat.isCustom) return `${base} · ${MATERIAL_SELECT.CUSTOM_TAG}`;
  return base;
}

function isPointerOverHistogram(x: number, y: number): boolean {
  const el = document.elementFromPoint(x, y);
  return !!el?.closest('[data-absorption-histogram]');
}

export function MaterialSelect({
  value,
  onChange,
  materials,
  materialColors,
  placeholder = MATERIAL_SELECT.PLACEHOLDER_LABEL,
  clearLabel,
  isMixed = false,
  variant = 'explorer',
  allowClear = true,
  fitContent: fitContentProp,
  alignRight: alignRightProp,
  allowCustom = false,
  disabled = false,
}: MaterialSelectProps) {
  const variantDefaults = VARIANT_DEFAULTS[variant];
  const fitContent = fitContentProp ?? variantDefaults.fitContent;
  const alignRight = alignRightProp ?? variantDefaults.alignRight;
  const resolvedClearLabel = clearLabel ?? placeholder;

  /** Where the histogram opened from the trigger icon sits; null while it is closed. */
  const [histPos, setHistPos] = useState<{ x: number; y: number } | null>(null);
  const [iconCenter, setIconCenter] = useState<{ x: number; y: number } | null>(null);
  const histArmedRef = useRef(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointerRef = useRef({ x: 0, y: 0 });

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const hideHistogram = useCallback(() => {
    clearHideTimer();
    histArmedRef.current = false;
    setHistPos(null);
    setIconCenter(null);
  }, [clearHideTimer]);

  const scheduleHideIfPointerOff = useCallback(() => {
    if (hideTimerRef.current !== null) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      hideHistogram();
    }, HIST_POINTER_OFF_HIDE_MS);
  }, [hideHistogram]);

  const selectedMat = materials.find((m) => m.id === value);

  // Every material (the list searches and filters on its own): resolves the trigger's label.
  const cardOptions: CardSelectOption[] = useMemo(() => {
    const materialOpts: CardSelectOption[] = materials.map((mat) => ({
      value: mat.id,
      label: materialLabel(mat),
      badgeColor: materialColors.get(mat.id) ?? 'var(--color-secondary-hover)',
    }));
    if (!allowClear) return materialOpts;
    return [{ value: '', label: resolvedClearLabel }, ...materialOpts];
  }, [materials, materialColors, allowClear, resolvedClearLabel]);

  const triggerStyle = useMemo((): CSSProperties => {
    if (!value) {
      if (isMixed) return { color: 'var(--color-mixed)' };
      return { color: 'var(--color-primary)' };
    }
    return {};
  }, [value, isMixed]);

  const triggerBadgeColor = value
    ? (materialColors.get(value) ?? 'var(--color-secondary-hover)')
    : undefined;

  /** Show the full histogram scaled from the mini icon center. */
  const handleIconClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedMat?.coeffs || !selectedMat.center_freqs) return;

    if (histPos) {
      hideHistogram();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    lastPointerRef.current = { x: cx, y: cy };
    histArmedRef.current = false;
    setIconCenter({ x: cx, y: cy });
    setHistPos({ x: cx - HIST_W / 2, y: cy - HIST_H / 2 });
    window.setTimeout(() => { histArmedRef.current = true; }, HIST_ARM_DELAY_MS);
  }, [selectedMat, histPos, hideHistogram]);

  const handleHistMouseEnter = useCallback(() => {
    clearHideTimer();
  }, [clearHideTimer]);

  const handleHistMouseLeave = useCallback(() => {
    if (!histArmedRef.current) return;
    scheduleHideIfPointerOff();
  }, [scheduleHideIfPointerOff]);

  const showHistogram = !!(selectedMat?.coeffs && selectedMat.center_freqs && histPos);
  const histSvg = selectedMat?.coeffs && selectedMat.center_freqs
    ? buildAbsorptionHistogramSVG(selectedMat.coeffs, selectedMat.center_freqs)
    : '';

  useEffect(() => {
    if (!showHistogram) {
      clearHideTimer();
      return;
    }

    const considerPointer = (x: number, y: number) => {
      lastPointerRef.current = { x, y };
      if (isPointerOverHistogram(x, y)) {
        clearHideTimer();
      } else {
        scheduleHideIfPointerOff();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      considerPointer(e.clientX, e.clientY);
    };
    const onScroll = () => {
      const { x, y } = lastPointerRef.current;
      considerPointer(x, y);
    };

    document.addEventListener('pointermove', onPointerMove);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [showHistogram, clearHideTimer, scheduleHideIfPointerOff]);

  // Build mini icon SVG for the trigger
  const miniIconSvg = useMemo(() => {
    if (!selectedMat?.coeffs) return null;
    return buildMiniHistogramSVG(selectedMat.coeffs, MINI_ICON_SIZE);
  }, [selectedMat]);

  return (
    <>
      <div className="material-select flex items-center gap-1 min-w-0">
        {miniIconSvg && (
          <button
            type="button"
            className="shrink-0 cursor-pointer p-0 border-0 bg-transparent"
            style={{ width: MINI_ICON_SIZE, height: MINI_ICON_SIZE, borderRadius: 2, overflow: 'hidden' }}
            aria-label="Show absorption histogram"
            onClick={handleIconClick}
            dangerouslySetInnerHTML={{ __html: miniIconSvg }}
          />
        )}
        <CardSelect
          value={value}
          onChange={onChange}
          options={cardOptions}
          placeholder={placeholder}
          disabled={disabled}
          forceMenu
          compact
          fitContent={fitContent}
          alignMenu={alignRight ? 'right' : 'left'}
          menuMaxHeight={MATERIAL_SELECT.MENU_MAX_HEIGHT_PX}
          menuContentWidth={MATERIAL_SELECT.MENU_WIDTH_PX}
          menuContent={(close) => (
            <MaterialList
              materials={materials}
              value={value}
              onChange={onChange}
              onClose={close}
              {...(allowClear ? { clearLabel: resolvedClearLabel } : {})}
              isMixed={isMixed}
              footer={allowCustom ? <MaterialSelectFooter close={close} onCreated={onChange} /> : undefined}
            />
          )}
          {...(variantDefaults.triggerMaxWidth !== undefined
            ? { triggerMaxWidth: variantDefaults.triggerMaxWidth }
            : {})}
          triggerStyle={triggerStyle}
          triggerBadgeColor={triggerBadgeColor}
        />
      </div>

      {/* Portaled to the body: a card's backdrop-blur makes it the containing block of `fixed` descendants. */}
      {showHistogram && histPos && createPortal(
        <div
          data-absorption-histogram=""
          className="fixed"
          onMouseEnter={handleHistMouseEnter}
          onMouseLeave={handleHistMouseLeave}
          dangerouslySetInnerHTML={{ __html: histSvg }}
          style={{
            left: histPos.x,
            top: histPos.y,
            width: HIST_W,
            height: HIST_H,
            borderRadius: `${UI_BORDER_RADIUS.SM}px`,
            overflow: 'hidden',
            border: '1px solid var(--color-secondary-light)',
            boxShadow: 'var(--shadow-lg)',
            zIndex: 100000,
            ...(iconCenter
              ? {
                  transformOrigin: `${iconCenter.x - histPos.x}px ${iconCenter.y - histPos.y}px`,
                  animation: 'hist-scale-in 0.15s ease-out forwards',
                }
              : {}),
          }}
        />,
        document.body,
      )}
    </>
  );
}
