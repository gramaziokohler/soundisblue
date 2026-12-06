'use client';

/** Hook returning the resolver of in-app help cards: the doc entry of a control, linked to the doc site except in the public share view. */

import { useCallback } from 'react';
import { docHelp } from '@/content/docs';
import { useCanEdit } from '@/hooks/useCanEdit';
import type { HoverHelp } from '@/types/help';

/**
 * The docs live behind the app's login, so the anonymous share view must not link there: it gets the
 * same card without "Read more". Call once per component, then resolve each control by id.
 *
 * Usage:
 * ```tsx
 * const help = useDocHelp();
 * <RangeSlider label="Rays" help={help('simulation.ray-tracing.n_rays')} ... />
 * ```
 */
export function useDocHelp(): (id: string) => HoverHelp | undefined {
  const canEdit = useCanEdit();
  return useCallback((id: string) => docHelp(id, { link: canEdit }), [canEdit]);
}
