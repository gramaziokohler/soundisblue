/** Doc entry of the wave-based simulation (card type `pffdtd`): a finite-difference solve of the wave equation on the GPU. */

import { CARD_TYPE_LABELS } from '@/types/card';
import type { DocEntry } from '@/types/docs';
import { PFFDTD } from '@/utils/constants';

const CM_PER_M = 100;

export const wave: DocEntry = {
  id: 'simulation.wave',
  slug: 'wave',
  mode: 'pffdtd',
  title: CARD_TYPE_LABELS['pffdtd'],
  summary: 'Solves waves on a GPU. Choose it for the low band, up to a max frequency you set.',
  lead: 'Solves the wave equation on a grid filling your model, on the GPU, up to the maximum frequency you set.',
  useFor: 'Impulse responses up to the max frequency you set, on a GPU.',
  notFor: 'The full band: the response holds nothing above max frequency. Choose Ray-tracing or Hybrid.',
  body: [
    'Your model is voxelised on a regular grid. The cell size follows the max frequency and the points per wavelength, so a higher max frequency needs a finer grid, more GPU memory and more time.',
    'The card shows a red notice when the grid does not fit the GPU memory free now, and marks on the sliders where it stops fitting.',
    'Run the geometry check first. It reports the grid, the memory, an estimated run time, and any source or listener too close to a surface.',
  ],
  params: [
    {
      key: 'simulation_mode',
      label: 'Simulation Mode',
      summary: 'Choose Mono for one channel, or FOA to listen in 3D.',
      body: 'Mono has 1 channel and FOA 4.',
    },
    {
      key: 'fmax',
      label: 'Max frequency',
      summary: 'Set the highest frequency you need. A higher one makes the grid finer and costlier.',
      body: 'The response is band-limited to this frequency. Octave bands that reach above it are not reported, and the single numbers are left out when the 1 kHz band is above it.',
      unit: 'Hz',
    },
    {
      key: 'ppw',
      label: 'Grid spacing',
      summary: 'Keep the recommended spacing. Go finer only to compare waveforms sample by sample.',
      body: `The card shows the size of the cells in mm and stores points per wavelength at the max frequency, so a new max frequency keeps the accuracy and moves the spacing. The recommended ${PFFDTD.RECOMMENDED_PPW} points per wavelength is enough for decay times, clarity, levels and listening. Halving the spacing costs 16 times the time. Comparing waveforms sample by sample needs about ${PFFDTD.PHASE_ACCURATE_PPW} points per wavelength. A run may refine the spacing slightly so that walls fall on cell faces.`,
    },
    {
      key: 'duration',
      label: 'IR length',
      summary: "Leave it on the room's decay. Set a length to fix it.",
      body: "New cards take the length from the room's decay: 1.2 times the longest Eyring reverberation time of the model over the octave bands up to the max frequency, between 0.3 and 5 s. Turn that off to show the IR length slider and set it yourself.",
      unit: 's',
    },
    {
      key: 'precision',
      label: 'Double precision',
      summary: 'Keep double unless GPU memory is short. Single halves it but drifts on fine grids.',
      body: `Single precision stores each grid point in half the GPU memory and runs about 1.5 times faster. It matches double down to a ${PFFDTD.SINGLE_MIN_SPACING_M * CM_PER_M} cm grid spacing. On finer grids the lowest bands drift. Double precision is exact on any grid.`,
    },
    {
      key: 'air_absorption',
      label: 'Air absorption',
      summary: 'Keep it on for a real room. The solve then includes the damping by air.',
    },
    {
      key: 'free_mode',
      label: 'Free positioning',
      summary: 'Turn it on to move a listener or source after the run without another GPU run.',
      body: `Free listener: one GPU run per source, as usual. Free source: one run per listener, four for FOA, and the sources must be omnidirectional. After the run, a moved object takes the response of the nearest grid point. A move of more than ${PFFDTD.FREE_SNAP_RADIUS_M} m from a grid point needs a re-run. Free source gives no strength-G volume or wave animation. A directional source rules out Free listener.`,
    },
    {
      key: 'free_grid_spacing',
      label: 'Grid spacing',
      summary: 'Sets the spacing of the points where an object can be placed. Finer needs more memory.',
      body: 'This is the spacing of the recorded points for free positioning, not the cell size of the solver. Memory grows as 1 / spacing³, and the spacing is coarsened automatically if the recording would not fit.',
      unit: 'm',
    },
  ],
};
