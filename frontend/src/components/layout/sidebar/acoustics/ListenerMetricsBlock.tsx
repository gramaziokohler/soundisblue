/**
 * ListenerMetricsBlock — "At the listeners" on a simulation result card: the live STI and SPL (dB(A),
 * LAeq over the scene) at each listener of the run (useListenerMetrics, lib/acoustics/speech-metrics.ts),
 * with their mean over the listeners on top. They follow the sound cards' levels, mute, solo, categories
 * and timeline without a new run.
 *
 * Selecting an IR (a source-listener pair, useAcousticPathsStore.selected) highlights its listener's row
 * and opens its talkers (one STI per speech card); the talkers at the selected source are marked.
 * Clicking a row opens or closes its talkers too. Read-only: the share view shows it as is.
 */

'use client';

import { Fragment, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { HoverTip } from '@/components/ui/HoverTip';
import { useAcousticPathsStore } from '@/store';
import { SPEECH_METRICS } from '@/utils/constants';
import type { ListenerMetricsState } from '@/hooks/useListenerMetrics';
import type { ListenerMetricReason } from '@/lib/acoustics/speech-metrics';

const MUTED = { color: 'var(--color-on-blue-muted)' } as const;
const TEXT = { color: 'var(--color-on-blue)' } as const;
const BORDER = 'var(--color-on-blue-faint)';

/** Why a value shows "–". */
const REASONS: Record<ListenerMetricReason, string> = {
  'band-limited': 'Band-limited response: STI and SPL need every octave band up to 8 kHz',
  'unknown-scale': 'Uploaded impulse response: its level scale is unknown',
  'no-talker': 'No speech sound of the scene plays at a simulated source',
  'no-sound': 'No audible sound of the scene plays here',
  'missing-pair': 'This source was not simulated for this listener',
};

const formatSti = (v: number | null) => (v === null ? '–' : v.toFixed(SPEECH_METRICS.DIGITS.STI));
const formatSpl = (v: number | null) => (v === null ? '–' : v.toFixed(SPEECH_METRICS.DIGITS.SPL));

/** A value with its reason (or its meaning) on hover. */
function Value({ text, reason, title }: { text: string; reason: ListenerMetricReason | null; title: string }) {
  return (
    <HoverTip label={reason ? REASONS[reason] : title}>
      <span>{text}</span>
    </HoverTip>
  );
}

interface ListenerMetricsBlockProps {
  state: ListenerMetricsState;
  /** The card: an IR selected in its list highlights the listener. */
  configId: string;
  receiverDisplayNames?: Record<string, string>;
}

export function ListenerMetricsBlock({ state, configId, receiverDisplayNames }: ListenerMetricsBlockProps) {
  const selected = useAcousticPathsStore((s) => (s.selected?.configId === configId ? s.selected : null));
  const [openReceiver, setOpenReceiver] = useState<string | null>(null);

  const title = (
    <div className="flex items-center gap-1.5">
      <h3 className="text-xs font-semibold" style={TEXT}>At the listeners</h3>
      {state.available && (
        <Badge variant="neutral" size="xs" onBlueBackground title="Follows the sound cards' levels, mute, solo and timeline">
          live
        </Badge>
      )}
    </div>
  );
  if (!state.available) {
    return (
      <div className="card-stack--tight">
        {title}
        <p className="text-[10px]" style={MUTED}>Re-run the simulation to get STI and SPL at the listeners.</p>
      </div>
    );
  }

  const unplaced = new Set(state.rows.flatMap((r) => r.metrics.unplacedIds)).size;
  const cell = 'border px-1 py-0.5 text-[10px]';
  return (
    <div className="card-stack--tight">
      {title}
      <p className="text-[11px] tabular-nums" style={TEXT}>
        <HoverTip label="Speech transmission index (IEC 60268-16), mean over the listeners">
          <span>STI <strong>{formatSti(state.headline.sti)}</strong></span>
        </HoverTip>
        {' · '}
        <HoverTip label="Sound pressure level of the whole scene (LAeq), mean over the listeners">
          <span>SPL <strong>{formatSpl(state.headline.spl)}</strong> dB(A)</span>
        </HoverTip>
      </p>
      <table className="w-full border-collapse table-fixed tabular-nums">
        <thead>
          <tr>
            <th className={`${cell} text-left font-medium`} style={{ ...MUTED, borderColor: BORDER }}>Listener</th>
            <th className={`${cell} w-12 font-medium`} style={{ ...MUTED, borderColor: BORDER }}>STI</th>
            <th className={`${cell} w-16 font-medium`} style={{ ...MUTED, borderColor: BORDER }}>SPL dB(A)</th>
          </tr>
        </thead>
        <tbody>
          {state.rows.map(({ receiverId, metrics }) => {
            const isSelected = selected?.receiverId === receiverId;
            const open = metrics.talkers.length > 0 && (isSelected || openReceiver === receiverId);
            const rowStyle = { borderColor: BORDER, ...TEXT, ...(isSelected ? { background: BORDER } : {}) };
            return (
              <Fragment key={receiverId}>
                <tr>
                  <td className={`${cell} text-left`} style={rowStyle}>
                    <button
                      type="button"
                      className="flex w-full min-w-0 cursor-pointer items-center gap-1 text-left"
                      onClick={() => setOpenReceiver(openReceiver === receiverId ? null : receiverId)}
                      aria-expanded={open}
                      disabled={metrics.talkers.length === 0}
                    >
                      <span className="truncate">{receiverDisplayNames?.[receiverId] ?? receiverId}</span>
                      {metrics.talkers.length > 0 && (
                        <ChevronDown size={10} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
                      )}
                    </button>
                  </td>
                  <td className={`${cell} text-center font-semibold`} style={rowStyle}>
                    <Value text={formatSti(metrics.sti)} reason={metrics.stiReason} title="STI: mean of the talkers, weighted by speaking time" />
                  </td>
                  <td className={`${cell} text-center font-semibold`} style={rowStyle}>
                    <Value text={formatSpl(metrics.spl)} reason={metrics.splReason} title="LAeq of every audible sound over the scene" />
                  </td>
                </tr>
                {open && metrics.talkers.map((talker) => {
                  const atSource = !!selected && isSelected && talker.sourceId === selected.sourceId;
                  return (
                    <tr key={talker.key}>
                      <td className={`${cell} pl-3 text-left`} style={{ borderColor: BORDER, ...(atSource ? TEXT : MUTED) }}>
                        <HoverTip label={`${atSource ? 'At the selected source · ' : ''}speaks ${Math.round(talker.speakingSec)} s of the scene`}>
                          <span className={`block truncate ${atSource ? 'font-semibold' : ''}`}>
                            {atSource ? '● ' : ''}{talker.label}
                          </span>
                        </HoverTip>
                      </td>
                      <td className={`${cell} text-center`} style={{ borderColor: BORDER, ...(atSource ? TEXT : MUTED) }}>
                        <Value text={formatSti(talker.sti)} reason={talker.reason} title="This talker's STI, the other sounds masking it while it speaks" />
                      </td>
                      <td className={cell} style={{ borderColor: BORDER }} />
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {unplaced > 0 && (
        <p className="text-[10px]" style={MUTED}>
          {unplaced} sound{unplaced === 1 ? ' is' : 's are'} at no simulated source: left out.
        </p>
      )}
    </div>
  );
}
