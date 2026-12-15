/**
 * Persisted per-object assignments (material id, scattering) → the Map the material store holds.
 *
 * Both are keyed by the model's object id (manifest id = viewer node id = saved key), so this is a copy, not a
 * translation.
 */
export function toAssignmentMap<T extends string | number>(source: Record<string, T> | null | undefined): Map<string, T> {
  return new Map(Object.entries(source ?? {}));
}
