/** Doc entry of the ray-tracing simulation (card type `pyroomacoustics`): image sources and rays on the CPU. */

import { CARD_TYPE_LABELS } from '@/types/card';
import type { DocEntry } from '@/types/docs';

export const rayTracing: DocEntry = {
  id: 'simulation.ray-tracing',
  slug: 'ray-tracing',
  mode: 'pyroomacoustics',
  title: CARD_TYPE_LABELS['pyroomacoustics'],
  summary: 'Whole band on the CPU. Choose it above the Schroeder frequency or without a GPU.',
  lead: 'Traces image sources and rays through your model to give an impulse response for each source and listener pair.',
  useFor: 'Impulse responses over the full band, without a GPU.',
  notFor: 'Frequencies below the Schroeder frequency: choose Hybrid, which solves them with waves.',
  body: [
    'Image sources find the early reflections up to the order you set. With ray tracing on, rays carry the late reverberation.',
    'The room is your Speckle model with the materials you assigned to its objects, never a box.',
    'The output is Mono (1 channel), FOA (4), SOA (9) or TOA (16). SOA and TOA need the compas_acoustics engine.',
  ],
  params: [
    {
      key: 'simulation_mode',
      label: 'Simulation Mode',
      summary: 'Choose Mono for one channel, or an ambisonic order to listen in 3D.',
      body: 'Mono has 1 channel, FOA 4, SOA 9 and TOA 16. SOA and TOA are second and third order ambisonics and need the compas_acoustics engine. The acoustic parameters are measured on the first channel of each response.',
    },
    {
      key: 'max_order',
      label: 'Image-Source order',
      summary: 'Raise it for more exact early reflections. Order 0 keeps only the direct sound.',
    },
    {
      key: 'ray_tracing',
      label: 'Ray tracing (hybrid)',
      summary: 'Turn it on to trace rays for the late reverberation. Off skips the rays.',
      body: 'With an ambisonic output and the reverb tail on Automatic, the late field follows the rays when they are on and the Eyring estimate when they are off.',
    },
    {
      key: 'n_rays',
      label: 'Rays',
      summary: 'Start from the recommended count. More rays lower the error of the late decay.',
      body: 'The recommended count comes from the volume of the box around the acoustic layer, or around the model when there is none, so that each bin of the late energy histogram stays within about 1 dB. Double-click the maximum label to raise the limit of the slider.',
    },
    {
      key: 'tail',
      label: 'Reverb tail',
      summary: 'Automatic follows the rays. Pick Eyring or Sabine for a statistical tail.',
      body: 'Only for ambisonic output with the compas_acoustics engine. Automatic is ray-traced when ray tracing is on and Eyring otherwise. Ray-traced as reference follows the energy decay of a ray-traced run. Eyring gives a diffuse-field decay from the room volume and absorption, best for evenly absorbing rooms. Sabine is for lightly absorbing rooms only. Ray-traced SH moments takes the late energy, its decay and its arrival direction from the rays, and is available for FOA only.',
    },
    {
      key: 'diffraction',
      label: 'Edge diffraction',
      summary: 'Turn it on when sound must reach behind obstacles or around corners.',
      body: 'UDFA is a fast first-order diffraction filter. BTMS is the reference: first and second order, slower, and for ambisonic output only. Both need the compas_acoustics engine. Diffraction is not available when the run maps grid listeners.',
    },
    {
      key: 'engine',
      label: 'Engine',
      summary: 'Leave it on Automatic. Pick pyroomacoustics only to compare with the legacy engine.',
      body: 'Automatic uses the default engine of the server: compas_acoustics, or pyroomacoustics when compas_acoustics is not installed.',
      hidden: true,
    },
    {
      key: 'paths_diffraction',
      label: 'Show diffracted paths',
      summary: 'Turn it on to also draw the first-order diffracted paths when you hover an IR.',
      body: 'Needs edge diffraction to be on.',
      hidden: true,
    },
    {
      key: 'paths_max_order',
      label: 'Stored path order',
      summary: 'Raise it to draw longer image-source paths when you hover or select an IR.',
      body: 'Never above the image-source order of the run.',
      hidden: true,
    },
    {
      key: 'n_slopes',
      label: 'Decay slopes',
      summary: 'Use 2 or more for coupled volumes, a room opening onto another.',
      body: 'Needs a ray-traced tail, and an ambisonic output with the compas_acoustics engine.',
      hidden: true,
    },
    {
      key: 'scattering_split',
      label: 'Scattered early reflections',
      summary: 'Turn it on to split the early part into specular and scattered contributions.',
      body: 'For ambisonic output with the compas_acoustics engine.',
      hidden: true,
    },
    {
      key: 'air_absorption',
      label: 'Air absorption',
      summary: 'Keep it on for a real room; turn it off to leave out the damping by air.',
      body: 'With the compas_acoustics engine, the temperature and relative humidity under Additional settings set the absorption (ISO 9613-1).',
    },
    {
      key: 'air_temperature',
      label: 'Custom air temperature',
      summary: 'Turn it on to set the temperature yourself. Off derives it from the sound speed.',
      body: 'Off, the temperature follows the global sound speed, where 343 m/s is about 20 °C. The compas_acoustics engine derives the speed of sound from the temperature and the humidity.',
      hidden: true,
    },
    {
      key: 'air_humidity',
      label: 'Relative humidity',
      summary: 'Set it to the humidity of the room. With the temperature it sets the air absorption.',
      unit: '%',
      hidden: true,
    },
    {
      key: 'ray_energy_threshold_db',
      label: 'Ray energy cut',
      summary: 'Lower it to run faster. Below about 100 dB the late decay can bend.',
      body: 'A ray stops once it has lost this much energy. The legacy pyroomacoustics engine stops at 70 dB, where the rays end together and bend the decay, so T30 can read long. The default of 120 dB costs about 40 % more ray tracing.',
      unit: 'dB',
      hidden: true,
    },
    {
      key: 'seed',
      label: 'Seed',
      summary: 'Change it to see how much the ray tracing varies. The same seed gives the same result.',
      hidden: true,
    },
    {
      key: 'parallel',
      label: 'Parallel processing',
      summary: 'Leave it on to use several server processes for one run.',
      body: 'A run uses up to 8 processes by default, never more than the server has CPUs. Processes left over split the rays of each room, so the result is statistically equivalent to a single process but not bit-identical. Off runs everything in one process.',
    },
  ],
};
