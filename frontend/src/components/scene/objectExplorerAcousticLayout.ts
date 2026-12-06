/** Shared sizing constants of the Object Explorer panel and its bottom bar. */

import { estimateFieldWidthCh } from '@/components/ui/numberFieldSizing';
import {
  PYROOMACOUSTICS_SCATTERING_MIN,
  PYROOMACOUSTICS_SCATTERING_MAX,
} from '@/utils/constants';

/** Width of the scattering field in the bottom bar's selection editor. */
export const OBJECT_EXPLORER_SCATTERING_FIELD_CH = estimateFieldWidthCh(
  PYROOMACOUSTICS_SCATTERING_MIN,
  PYROOMACOUSTICS_SCATTERING_MAX,
  2,
);

/** Horizontal padding shared by the panel header and its content (px): the card inset. */
export const OBJECT_EXPLORER_ROW_PADDING_PX = 8;

/** Space kept free at the right of the bottom bar for the panel's resize handle (px). */
export const OBJECT_EXPLORER_RESIZE_CLEARANCE_PX = 12;
