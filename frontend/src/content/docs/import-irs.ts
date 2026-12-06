/** Doc entry of the import of impulse responses (card type `import-irs`): responses you measured or computed elsewhere. */

import { CARD_TYPE_LABELS } from '@/types/card';
import type { DocEntry } from '@/types/docs';
import { IMPULSE_RESPONSE } from '@/utils/constants';

export const importIrs: DocEntry = {
  id: 'simulation.import-irs',
  slug: 'import-irs',
  mode: 'import-irs',
  title: CARD_TYPE_LABELS['import-irs'],
  summary: 'Use impulse responses measured or computed elsewhere, one per listener or per pair.',
  lead: 'Assigns the impulse responses you upload to the sources and listeners of your scene, so they are used for listening.',
  useFor: 'Measured impulse responses, or ones computed by another tool.',
  notFor: 'A model without responses: run Ray-tracing, Wave-based or Hybrid instead.',
  body: [
    `Files can be WAV, FLAC, AIFF or OGG, with up to ${IMPULSE_RESPONSE.MAX_CHANNELS} channels (third-order ambisonics). Files with 9 to 15 channels are stored as second order.`,
  ],
  params: [
    {
      key: 'irImportMode',
      label: 'Import granularity',
      summary: 'One per listener is quicker. One per pair gives each source its own response.',
      body: 'One per listener applies a single response to all the source pairs of that listener. One per pair takes one response for each source and listener pair.',
    },
    {
      key: 'irGain',
      label: 'IR Gain',
      summary: 'Adds a flat offset to every IR peak: negative toward mute, positive toward clipping.',
      body: 'The slider range runs from where an assigned response mutes to where it clips.',
      hidden: true,
    },
    {
      key: 'irNormalizeEnabled',
      label: `Normalize IR (peak to ${IMPULSE_RESPONSE.NORMALIZATION_SCALE})`,
      summary: 'Turn it on to bring every assigned IR to the same peak.',
      hidden: true,
    },
  ],
};
