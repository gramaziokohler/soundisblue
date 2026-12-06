/** Doc entry of the hybrid simulation (card type `hybrid`): the wave solver below a crossover frequency, rays above it. */

import { CARD_TYPE_LABELS } from '@/types/card';
import type { DocEntry } from '@/types/docs';
import { HYBRID } from '@/utils/constants';

export const hybrid: DocEntry = {
  id: 'simulation.hybrid',
  slug: 'hybrid',
  mode: 'hybrid',
  title: CARD_TYPE_LABELS['hybrid'],
  summary: 'Wave solver below the crossover, rays above it. Choose it for the full band in one run.',
  lead: 'Joins a wave-based solution below a crossover frequency with a ray-traced one above it, into one impulse response.',
  useFor: 'The full band, with the low frequencies solved by waves.',
  notFor: 'A machine without a GPU, unless you switch the wave part off.',
  body: [
    'By default the crossover is the Schroeder frequency of the room, taken from the last run or estimated from the acoustic layer and its materials. Drag the handle on the band to set your own.',
    `Both parts run at once and are joined by a fourth-order Linkwitz-Riley crossover, which adds no ringing before the direct sound. The wave part is solved up to ${HYBRID.WAVE_FMAX_MARGIN} times the crossover, for headroom. The card warns when the parts differ by more than ${HYBRID.MISMATCH_WARNING_DB} dB in the octave of the crossover.`,
    'The settings of each part are those of the Ray-tracing and Wave-based simulations.',
  ],
  params: [
    {
      key: 'simulation_mode',
      label: 'Simulation Mode',
      summary: 'Choose Mono for one channel or FOA for four. The hybrid has no SOA or TOA.',
    },
    {
      key: 'parts',
      label: 'Parts',
      summary: 'Switch a part off to run the other alone. Rays alone need no GPU.',
      body: 'Both joins the wave solver and the rays. Wave alone solves up to the crossover itself, and nothing above it is simulated. Rays alone covers the full band.',
    },
    {
      key: 'crossover_hz',
      label: 'Crossover frequency',
      summary: 'Keep it at the recommended line, or lower it when the wave grid does not fit the GPU.',
      body: `Drag the handle on the band. Dropping it on the recommended line follows the room again; anywhere else sets a manual frequency, between ${HYBRID.CROSSOVER_HZ_MIN} and ${HYBRID.CROSSOVER_HZ_MAX} Hz. Click GPU max to move it to the highest frequency that fits. When the room is unknown the plan falls back to ${HYBRID.CROSSOVER_HZ_DEFAULT} Hz.`,
      unit: 'Hz',
    },
    {
      key: 'level_match',
      label: 'Match levels at the crossover',
      summary: 'Turn it on to scale the wave part to the rays in the octave of the crossover.',
      body: 'The scaling is limited to 6 dB either way. New cards have it on.',
    },
    {
      key: 'crossover_mode',
      label: 'Crossover mode',
      summary: 'Follow the Schroeder frequency of the room, or fix a frequency yourself.',
      body: 'Set by the band: the recommended line is Schroeder, anywhere else is manual.',
      hidden: true,
    },
    {
      key: 'crossover_factor',
      label: 'Crossover factor',
      summary: 'Scales the Schroeder frequency to give the crossover. The band keeps it at 1.',
      hidden: true,
    },
  ],
};
