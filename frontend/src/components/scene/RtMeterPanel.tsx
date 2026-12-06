'use client';

/** Panel of the reverberation-time meter: one bar per octave band over the target range, and the target's two fields. */

import { NumberField } from '@/components/ui/NumberField';
import type { RtMeterSource } from '@/hooks/useRtMeterBands';
import { bandShortLabel } from '@/lib/acoustics/material-list';
import { isOutsideTarget, rtAxisMax, withTargetEdge, type RtBand } from '@/lib/acoustics/rt-estimate';
import { RT_METER, SCENE_BOTTOM_BAR } from '@/utils/constants';
import type { RtTarget } from '@/types/acoustics';

interface RtMeterPanelProps {
  bands: readonly RtBand[];
  /** Where the bands come from; `cardName` names the simulated card. */
  source: RtMeterSource;
  cardName: string | null;
  target: RtTarget;
  onTargetChange: (target: RtTarget) => void;
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
const seconds = (value: number) => value.toFixed(RT_METER.DECIMALS);

/**
 * Floating frosted panel above the bottom-bar button. The bars share one time axis; the target range is
 * drawn across them as a band, and a bar outside it carries the accent dot (neither an estimate nor a
 * simulated value is an error, so nothing turns red). A line under the title names the source. Its fields edit the target, a view preference kept in the UI store.
 */
export function RtMeterPanel({ bands, source, cardName, target, onTargetChange }: RtMeterPanelProps) {
  const simulated = source === 'simulated';
  const axisMax = rtAxisMax(bands, target);
  const commit = (edge: 'min' | 'max') => (value: number | null) => {
    if (value === null || !Number.isFinite(value)) return;
    onTargetChange(withTargetEdge(target, edge, value));
  };

  return (
    <div
      className="rt-panel backdrop-blur-lg backdrop-saturate-150"
      role="dialog"
      aria-label={RT_METER.PANEL_TITLE}
      style={{
        position: 'absolute',
        right: 0,
        bottom: `calc(100% + ${SCENE_BOTTOM_BAR.POPOVER_OFFSET}px)`,
        width: RT_METER.PANEL_WIDTH,
      }}
    >
      <span className="rt-panel__title">{RT_METER.PANEL_TITLE}</span>
      <span className="rt-panel__note">
        {simulated ? `${RT_METER.SOURCE_SIMULATED} · ${cardName}` : RT_METER.SOURCE_ESTIMATE}
      </span>

      <div className="rt-plot" aria-hidden="true">
        <div
          className="rt-plot__target"
          style={{ bottom: percent(target.min / axisMax), height: percent((target.max - target.min) / axisMax) }}
        />
        {bands.map((band) => (
          <div key={band.hz} className="rt-plot__col">
            <div className="rt-bar" style={{ height: percent(band.seconds / axisMax) }}>
              {isOutsideTarget(band.seconds, target) && <span className="rt-dot rt-bar__dot" />}
            </div>
          </div>
        ))}
      </div>

      <ul className="rt-cols">
        {bands.map((band) => (
          <li key={band.hz} className="rt-cols__item">
            <span className="rt-cols__value">
              {seconds(band.seconds)}
              {isOutsideTarget(band.seconds, target) && <span className="sr-only"> {RT_METER.OUTSIDE_WORD}</span>}
            </span>
            <span className="rt-cols__label">{bandShortLabel(band.hz)}</span>
          </li>
        ))}
      </ul>

      <div className="rt-panel__target">
        <span className="rt-panel__target-label">{RT_METER.TARGET_LABEL}</span>
        <span className="rt-panel__field">
          <NumberField
            value={target.min}
            onCommit={commit('min')}
            step={RT_METER.TARGET_STEP_S}
            min={RT_METER.TARGET_RANGE_S.min}
            max={target.max - RT_METER.TARGET_STEP_S}
            aria-label={RT_METER.TARGET_MIN_LABEL}
            size="fill" // exception: the 7ch `.rt-panel__field` parent owns the width
            containerStyle={{ width: '100%' }}
          />
        </span>
        <span aria-hidden="true">to</span>
        <span className="rt-panel__field">
          <NumberField
            value={target.max}
            onCommit={commit('max')}
            step={RT_METER.TARGET_STEP_S}
            min={target.min + RT_METER.TARGET_STEP_S}
            max={RT_METER.TARGET_RANGE_S.max}
            aria-label={RT_METER.TARGET_MAX_LABEL}
            size="fill" // exception: the 7ch `.rt-panel__field` parent owns the width
            containerStyle={{ width: '100%' }}
          />
        </span>
        <span>s</span>
      </div>

      <p className="rt-panel__note">{simulated ? RT_METER.NOTE_SIMULATED : RT_METER.NOTE}</p>
    </div>
  );
}
