using System.Collections.Generic;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>A source part through the import's steps: join the face meshes, place, clean, metres, SBM1, hash.</summary>
    public static class ObjectBuilder
    {
        /// <returns>the object and its blob, or null with a warning when nothing with an area is left</returns>
        public static MeshedObject? Build(SourcePart part, double scaleToMetres, out SyncWarning? warning)
        {
            warning = null;
            IReadOnlyList<RawMesh> meshes = part.Meshes();
            if (meshes.Count == 0)
            {
                warning = Warn("no_render_mesh", part);
                return null;
            }
            var placed = MeshRules.Place(RawMesh.Join(meshes), part.Transform);
            var cleaned = MeshRules.Clean(placed);
            if (cleaned.Mesh.TriangleCount == 0)
            {
                warning = Warn(cleaned.InvalidTriangles > 0 ? "invalid_vertices" : "empty_mesh", part);
                return null;
            }
            if (cleaned.InvalidTriangles > 0) warning = Warn("invalid_vertices", part);
            var metric = MeshRules.ToMetres(cleaned.Mesh, scaleToMetres);
            byte[] blob = Sbm1.Encode(metric);
            var obj = new SyncObject
            {
                Id = part.Id,
                Name = part.Name,
                Layer = part.LayerId,
                Mesh = Sbm1.Hash(blob),
                NVertices = metric.VertexCount,
                NTriangles = metric.TriangleCount,
                Bbox = MeshRules.BoundingBox(metric),
                SourceType = part.SourceType,
                Visible = part.Visible,
            };
            return new MeshedObject(obj, blob);
        }

        private static SyncWarning Warn(string code, SourcePart part) =>
            new(code, part.Id, part.Name, part.LayerId, part.SourceType);
    }
}
