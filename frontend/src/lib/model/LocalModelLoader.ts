/**
 * Loads one bucket of a local model into the Speckle viewer as one subtree:
 * subtree root (the resource id) → one `Objects.Geometry.Mesh` node per object.
 *
 * Verified against @speckle/viewer@2.26.9:
 *  - The converter strips the count prefixes of `faces` by shortening the chunk in place, which a
 *    typed array does not allow. A chunk flagged `processed` is taken as plain triangle indices and
 *    skips that step, so indices stay typed and are never re-encoded.
 *  - Node ids containing `~` (instance) or `#` (duplicate) are parsed by the WorldTree: object ids
 *    must not contain them.
 */

import {
  Loader,
  LoaderEvent,
  SpeckleGeometryConverter,
  type WorldTree,
} from '@speckle/viewer';
import type { MeshCache } from '@/lib/model/mesh-cache';
import type { MeshData } from '@/lib/model/mesh-format';
import type { ModelMaterial, ModelObject } from '@/lib/model/model-types';
import { toSpeckleRenderMaterial } from '@/lib/model/render-material';
import { MODEL_TREE } from '@/utils/constants';

/**
 * What the viewer needs of an object; `id` becomes its viewer node id and applicationId. The app reads only the
 * id; `applicationId` (the same value) is written because the viewer's converter keys its colour, material and
 * instance proxies by it. It is the only place the app writes one. `material` is the object's render material,
 * already resolved from the manifest table (`resolveMaterial`); null leaves the viewer's default.
 */
export interface LoadableObject extends Pick<ModelObject, 'id' | 'name' | 'mesh'> {
  material: ModelMaterial | null;
}

interface TypedChunk {
  id: string;
  references: number;
  data: Float64Array | Uint32Array;
  processed?: boolean;
}

/** Speckle mesh with typed chunks, positions in metres. */
function toSpeckleMesh(object: LoadableObject, mesh: MeshData) {
  const vertices: TypedChunk[] = [{ id: `${object.id}:v`, references: 1, data: mesh.positions }];
  const faces: TypedChunk[] = [{ id: `${object.id}:f`, references: 1, data: mesh.indices, processed: true }];
  return {
    id: object.id,
    applicationId: object.id,
    name: object.name,
    speckle_type: MODEL_TREE.OBJECT_TYPE,
    units: 'm',
    vertices,
    faces,
    colors: [],
    ...(object.material ? { renderMaterial: toSpeckleRenderMaterial(object.material) } : {}),
  };
}

export class LocalModelLoader extends Loader {
  private isCancelled = false;
  private isFinished = false;

  constructor(
    private readonly tree: WorldTree,
    resourceId: string,
    private readonly objects: readonly LoadableObject[],
    private readonly meshes: MeshCache,
  ) {
    super(resourceId);
  }

  get resource(): string {
    return this._resource;
  }

  get finished(): boolean {
    return this.isFinished;
  }

  async load(): Promise<boolean> {
    // Copy every mesh first: a missing one must fail before the tree is touched.
    const raws = this.objects.map((object) => {
      const mesh = this.meshes.copy(object.mesh);
      if (!mesh) throw new Error(`Mesh ${object.mesh} of object ${object.id} is not cached`);
      return toSpeckleMesh(object, mesh);
    });
    if (this.isCancelled) return false;

    const root = this.tree.parse({
      id: this.resource,
      raw: { id: this.resource, speckle_type: MODEL_TREE.ROOT_TYPE },
      atomic: true,
      children: [],
    });
    this.tree.addSubtree(root);
    for (const raw of raws) {
      this.tree.addNode(this.tree.parse({ id: raw.id, raw, atomic: true, children: [] }), root);
    }

    const renderTree = this.tree.getRenderTree(this.resource);
    if (!renderTree) return false;
    this.isFinished = await renderTree.buildRenderTree(new SpeckleGeometryConverter(), (count) => {
      this.emit(LoaderEvent.Converted, { count });
    });
    return this.isFinished;
  }

  cancel(): void {
    this.isCancelled = true;
    this.isFinished = false;
  }
}
