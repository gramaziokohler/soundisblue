'use client';

/** Bottom-bar reverberation-time meter, shown in the Acoustics view mode: an "RT" button with one number that opens the band panel. */

import { useEffect, useRef, useState } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { RtMeterPanel } from '@/components/scene/RtMeterPanel';
import { useRtEstimate } from '@/hooks/useRtEstimate';
import { isOutsideTarget, rtHeadline } from '@/lib/acoustics/rt-estimate';
import { useSpeckleStore, useUIStore } from '@/store';
import { RT_METER } from '@/utils/constants';

/**
 * The estimate before any simulation, in the bottom bar next to the performance meter. It shows only in
 * the Acoustics view mode and once an estimate exists (a region box and an assigned material). The
 * button reads "RT" and the headline in seconds, with an accent dot when it leaves the target range.
 */
export function RtMeterButton() {
  const isAcoustic = useSpeckleStore((s) => s.viewMode === 'acoustic');
  return isAcoustic ? <RtMeter /> : null;
}

function RtMeter() {
  const bands = useRtEstimate();
  const target = useUIStore((s) => s.rtTarget);
  const setTarget = useUIStore((s) => s.setRtTarget);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Outside press and Escape close the panel.
  useEffect(() => {
    if (!open) return;
    const onPress = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const headline = bands ? rtHeadline(bands) : null;
  if (!bands || headline === null) return null;

  const outside = isOutsideTarget(headline, target);
  const value = headline.toFixed(RT_METER.DECIMALS);
  return (
    <div ref={rootRef} className="relative flex items-center">
      <HoverTip label={RT_METER.TIP}>
        <button
          type="button"
          className="bar-btn rt-btn"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${RT_METER.TIP}: ${value} s${outside ? `, ${RT_METER.OUTSIDE_WORD}` : ''}`}
        >
          <span>{RT_METER.LABEL}</span>
          <span className="rt-btn__value">{value} s</span>
          {outside && <span className="rt-dot" aria-hidden="true" />}
        </button>
      </HoverTip>
      {open && <RtMeterPanel bands={bands} target={target} onTargetChange={setTarget} />}
    </div>
  );
}
