/** Doc entry of the shoebox simulation (card type `resonance`): a box with a material on each face, rendered live by Resonance Audio. */

import { CARD_TYPE_LABELS } from '@/types/card';
import type { DocEntry } from '@/types/docs';
import { RESONANCE_AUDIO } from '@/utils/constants';

export const shoebox: DocEntry = {
  id: 'simulation.shoebox',
  slug: 'shoebox',
  mode: 'resonance',
  title: CARD_TYPE_LABELS['resonance'],
  summary: 'A live synthetic room for early design. It needs no model and no run.',
  lead: 'A box you place in the scene, with a material on each of its six faces, that gives the sounds inside it the reverb of that room.',
  useFor: 'Quick listening in a rectangular space, with or without a model.',
  notFor: 'Rooms that are not a box: use Ray-tracing, Wave-based or Hybrid on your model.',
  body: [
    `Each powered shoebox is its own room, and up to ${RESONANCE_AUDIO.MAX_ACTIVE_ROOMS} can be powered at once. A source inside several boxes shares its reverb between them. Outside every box, the nearest room is used.`,
    'Powering a shoebox and powering an impulse-response simulation are exclusive.',
  ],
  params: [
    {
      key: 'bounding_box',
      label: 'Show Bounding Box',
      summary: 'Hide the outline of the box in the 3D view when it is in the way.',
      body: 'The reset button next to it refits the box to the bounds of the model, or to the sounds when no model is loaded.',
    },
    {
      key: 'position',
      label: 'Position',
      summary: 'Move the centre of the box to where the room is.',
    },
    {
      key: 'size',
      label: 'Size',
      summary: 'Set the width, depth and height of the room.',
      body: `No side can be shorter than ${RESONANCE_AUDIO.MIN_ROOM_EXTENT} m.`,
      unit: 'm',
    },
    {
      key: 'materials',
      label: 'Materials',
      summary: 'Choose a material for all six faces, or open the list to set each face.',
      body: 'The selector shows (mixed) when the faces differ. Open (No Reflection) is a face that does not reflect.',
    },
  ],
};
