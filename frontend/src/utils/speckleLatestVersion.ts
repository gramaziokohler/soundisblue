/** Builds versioned model URLs and tells whether a Speckle version can be loaded by the viewer. */

/** Speckle bundle references (`bundle.<project>.<model>.<version>`) are not viewer-loadable. */
const BUNDLE_REF_PREFIX = 'bundle.';

/** `.../models/<id>[@<old>]` → `.../models/<id>@<versionId>`. */
export function withModelVersion(modelUrl: string, versionId: string): string {
  return `${modelUrl.replace(/(\/models\/[^/@?#]+)@[^/?#]+/, '$1')}@${versionId}`;
}

/** True when a resolved `{version_id, object_id}` is a version the viewer can load. */
export function isLoadableVersion(version: { version_id?: string | null; object_id?: string | null } | null | undefined): boolean {
  return !!version?.version_id && !!version.object_id && !version.object_id.startsWith(BUNDLE_REF_PREFIX);
}
