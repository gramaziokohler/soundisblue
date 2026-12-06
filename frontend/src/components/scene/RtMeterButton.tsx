'use client';

/** Bottom-bar reverberation-time meter, shown in the Acoustics view mode: an "RT" button with one number that opens the band panel. */

import { useEffect, useRef, useState } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { RtMeterPanel } from '@/components/scene/RtMeterPanel';
import { useRtMeterBands } from '@/hooks/useRtMeterBands';
import { isOutsideTarget, rtHeadline } from '@/lib/acoustics/rt-estimate';
import { useSpeckleStore, useUIStore } from '@/store';
import { RT_METER } from '@/utils/constants';

/**
 * The reverberation time in the bottom bar next to the performance meter: the estimate before any simulation,
 * the simulated T30 once a completed card is activated. It shows only in the Acoustics view mode and once
 * there is a value (a region box and an assigned material, or a simulated card). The button reads "RT" and
 * the headline in seconds on one line ("RT 1.57 s"); its hover text names the source and says when the value
 * is outside the target range (the panel draws that range).
 */
export function RtMeterButton() {
  const isAcoustic = useSpeckleStore((s) => s.viewMode === 'acoustic');
  return isAcoustic ? <RtMeter /> : null;
}

function RtMeter() {
  const { bands, source, cardName } = useRtMeterBands();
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
  const sourceNote = source === 'simulated' ? `${RT_METER.TIP_SIMULATED} · ${cardName}` : RT_METER.TIP;
  const outsideNote = `${RT_METER.OUTSIDE_NOTE} (${target.min.toFixed(RT_METER.DECIMALS)} to ${target.max.toFixed(RT_METER.DECIMALS)} s)`;
  const note = outside ? `${sourceNote}\n${outsideNote}` : sourceNote;
  return (
    <div ref={rootRef} className="relative flex shrink-0 items-center">
      <HoverTip label={RT_METER.TIP_TITLE} note={note}>
        <button
          type="button"
          className="bar-btn rt-btn"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${RT_METER.TIP_TITLE}: ${value} s. ${note.replace('\n', '. ')}`}
        >
          <span>{RT_METER.LABEL}</span>
          <span className="rt-btn__value">{value} s</span>
        </button>
      </HoverTip>
      {open && <RtMeterPanel bands={bands} source={source} cardName={cardName} target={target} onTargetChange={setTarget} />}
    </div>
  );
}
