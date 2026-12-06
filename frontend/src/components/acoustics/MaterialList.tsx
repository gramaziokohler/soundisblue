'use client';

/**
 * MaterialList
 *
 * The material picker: a search field, one chip per category (single choice), rows with the
 * material's name, a small absorption curve and its mean, and under the list the coefficients of the
 * highlighted material per octave band. Arrow keys move the highlight, Enter picks it, Escape closes.
 * Hosted by the MaterialSelect popover; it knows nothing about positioning.
 *
 * Usage:
 * ```tsx
 * <MaterialList materials={materials} value={id} onChange={setId} onClose={close} clearLabel="Unassign" />
 * ```
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { HoverTip, OptionalHoverTip } from '@/components/ui/HoverTip';
import { bandShortLabel, categoryChipLabel, filterMaterials, listCategories, materialBands, sparklinePath, stepHighlight } from '@/lib/acoustics/material-list';
import { getMaterialColorByAbsorption } from '@/utils/utils';
import { MATERIAL_LIST, MATERIAL_SELECT } from '@/utils/constants';

export interface MaterialListItem {
  id: string;
  name: string;
  /** Mean absorption over the bands (0-1). */
  absorption: number;
  category?: string;
  coeffs?: number[];
  center_freqs?: number[];
  /** User-defined material (marked "mine"). */
  isCustom?: boolean;
  /** Custom material from a shared soundscape, not in my library (marked "shared"). */
  isShared?: boolean;
}

export interface MaterialListProps {
  materials: MaterialListItem[];
  /** Selected material id; '' when none. */
  value: string;
  /** Receives the picked id, '' for the clear row. */
  onChange: (id: string) => void;
  /** Called after a pick and on Escape. */
  onClose?: () => void;
  /** Label of the clear row ('' on pick); the row is left out when omitted. */
  clearLabel?: string;
  /** The targets carry different materials: the clear row reads as the current, mixed state. */
  isMixed?: boolean;
  /** Pinned under the list, e.g. the "+ New material" actions. */
  footer?: ReactNode;
}

const CLEAR_ID = '';

/** Small absorption-per-band curve of a material, in the material's absorption colour. */
export function AbsorptionCurve({ coeffs, color }: { coeffs: number[]; color: string }) {
  const { SPARK_W: w, SPARK_H: h, SPARK_PAD: pad, SPARK_STROKE: stroke } = MATERIAL_LIST;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="block">
      <path d={`M${pad} ${h - pad}H${w - pad}`} fill="none" stroke="var(--color-border-strong)" />
      <path d={sparklinePath(coeffs, w, h, pad)} fill="none" stroke={color} strokeWidth={stroke} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function MaterialList({ materials, value, onChange, onClose, clearLabel, isMixed = false, footer }: MaterialListProps) {
  const uid = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollToActiveRef = useRef(true);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(value);

  const categories = useMemo(() => listCategories(materials), [materials]);
  const colors = useMemo(
    () => new Map(materials.map((m) => [m.id, getMaterialColorByAbsorption(m.absorption)])),
    [materials],
  );
  const visible = useMemo(() => filterMaterials(materials, query, category), [materials, query, category]);
  const hasClear = clearLabel !== undefined;
  const entryIds = useMemo(() => (hasClear ? [CLEAR_ID, ...visible.map((m) => m.id)] : visible.map((m) => m.id)), [hasClear, visible]);
  const activeId = highlightId !== null && entryIds.includes(highlightId) ? highlightId : (entryIds[0] ?? null);
  const active = visible.find((m) => m.id === activeId);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!scrollToActiveRef.current) return;
    scrollToActiveRef.current = false;
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const rowId = (id: string) => `${uid}-${id === CLEAR_ID ? 'clear' : id}`;

  const choose = (id: string) => {
    onChange(id);
    onClose?.();
  };

  /** Search or category changed: the first match is the highlight. */
  const refilter = (nextQuery: string, nextCategory: string | null) => {
    setQuery(nextQuery);
    setCategory(nextCategory);
    setHighlightId(filterMaterials(materials, nextQuery, nextCategory)[0]?.id ?? null);
    scrollToActiveRef.current = true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      scrollToActiveRef.current = true;
      setHighlightId(stepHighlight(entryIds, activeId, e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      // Never submit a form the picker sits in (the custom material dialog).
      e.preventDefault();
      e.stopPropagation();
      if (activeId !== null) choose(activeId);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      onClose?.();
    }
  };

  const activeCoeffs = active ? (active.coeffs ?? [active.absorption]) : [];
  const activeBands = active ? materialBands(activeCoeffs, active.center_freqs) : [];

  return (
    // min-h-0 / flex-auto: in the capped popover the rows area is the part that shrinks and scrolls; search, chips, detail and footer stay.
    <div className="material-list min-h-0 flex-auto">
      <label className="material-list-search">
        <Search size={12} aria-hidden="true" />
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${uid}-list`}
          aria-activedescendant={activeId !== null ? rowId(activeId) : undefined}
          aria-label={MATERIAL_LIST.SEARCH_PLACEHOLDER}
          placeholder={MATERIAL_LIST.SEARCH_PLACEHOLDER}
          autoComplete="off"
          value={query}
          onChange={(e) => refilter(e.target.value, category)}
          onKeyDown={onKeyDown}
        />
      </label>

      {categories.length > 0 && (
        <div className="material-list-chips" role="radiogroup" aria-label="Category">
          {[null, ...categories].map((c) => {
            const label = c === null ? MATERIAL_LIST.ALL_LABEL : categoryChipLabel(c);
            return (
              <OptionalHoverTip key={c ?? '__all__'} label={c !== null && label !== c ? c : undefined}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={category === c}
                  className="material-list-chip"
                  onClick={() => refilter(query, c)}
                >
                  {label}
                </button>
              </OptionalHoverTip>
            );
          })}
        </div>
      )}

      <div
        ref={listRef}
        id={`${uid}-list`}
        role="listbox"
        aria-label="Materials"
        className="material-list-rows min-h-0 flex-auto"
      >
        {hasClear && (
          <div
            id={rowId(CLEAR_ID)}
            role="option"
            aria-selected={value === CLEAR_ID}
            data-active={activeId === CLEAR_ID}
            className="material-list-row material-list-row--clear"
            style={{ color: isMixed && value === CLEAR_ID ? 'var(--color-mixed)' : 'var(--color-primary)' }}
            onPointerMove={() => activeId !== CLEAR_ID && setHighlightId(CLEAR_ID)}
            onClick={() => choose(CLEAR_ID)}
          >
            {clearLabel}
          </div>
        )}
        {visible.map((m) => {
          const mark = m.isShared ? MATERIAL_SELECT.SHARED_TAG : m.isCustom ? MATERIAL_SELECT.CUSTOM_TAG : null;
          return (
            <div
              key={m.id}
              id={rowId(m.id)}
              role="option"
              aria-selected={m.id === value}
              data-active={m.id === activeId}
              className="material-list-row"
              onPointerMove={() => activeId !== m.id && setHighlightId(m.id)}
              onClick={() => choose(m.id)}
            >
              <AbsorptionCurve coeffs={m.coeffs ?? [m.absorption]} color={colors.get(m.id) ?? 'currentColor'} />
              <HoverTip label={m.name} onlyWhenTruncated>
                <span className="material-list-name">
                  {m.name}
                  {mark && <span className="material-list-mark">{mark}</span>}
                </span>
              </HoverTip>
              <span className="material-list-mean">{m.absorption.toFixed(2)}</span>
            </div>
          );
        })}
        {visible.length === 0 && <EmptyState message={MATERIAL_LIST.EMPTY_MESSAGE} />}
      </div>

      {active && (
        <div className="material-list-detail">
          <div className="material-list-detail-head">
            <HoverTip label={active.name} onlyWhenTruncated>
              <span className="material-list-name">{active.name}</span>
            </HoverTip>
            {active.category && <Badge variant="neutral">{categoryChipLabel(active.category)}</Badge>}
          </div>
          <div className="material-list-bands" style={{ gridTemplateColumns: `repeat(${activeCoeffs.length}, 1fr)` }}>
            {activeCoeffs.map((a, i) => (
              <div key={i} className="material-list-band">
                <span>{activeBands[i] !== undefined ? bandShortLabel(activeBands[i]) : ''}</span>
                <b>{a.toFixed(2)}</b>
              </div>
            ))}
          </div>
        </div>
      )}

      {footer && <div className="material-list-footer">{footer}</div>}
    </div>
  );
}
