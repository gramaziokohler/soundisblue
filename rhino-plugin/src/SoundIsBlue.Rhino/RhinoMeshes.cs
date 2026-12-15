using System;
using System.Collections.Generic;
using System.Linq;
using Rhino.DocObjects;
using Rhino.Geometry;
using SoundIsBlue.Sync.Mesh;

namespace SoundIsBlue.Plugin
{
    /// <summary>
    /// The meshes of a document object, as the import reads them from a saved file: the cached render meshes of a
    /// Brep's faces in face order, an Extrusion's render mesh, a Mesh itself. Where Rhino has no render mesh (a
    /// wireframe-only document, a new object not yet shaded), the plugin meshes with the document's render mesh
    /// settings instead of skipping the object as the import must.
    /// </summary>
    internal static class RhinoMeshes
    {
        /// <summary>UI thread: reads or copies what it needs; the returned function runs on a worker thread.</summary>
        public static Func<IReadOnlyList<RawMesh>>? For(RhinoObject obj, MeshingParameters parameters)
        {
            switch (obj.Geometry)
            {
                case Mesh mesh:
                    var copy = mesh.DuplicateMesh();
                    return () => new[] { ToRaw(copy) };
                case Brep brep:
                    var faces = Enumerable.Range(0, brep.Faces.Count).Select(i => brep.Faces[i].GetMesh(MeshType.Render)).ToList();
                    if (faces.Count > 0 && faces.All(m => m != null && m.Faces.Count > 0))
                    {
                        var copies = faces.Select(m => m!.DuplicateMesh()).ToList();
                        return () => copies.Select(ToRaw).ToList();
                    }
                    return MeshOnDemand(brep.DuplicateBrep(), parameters);
                case Extrusion extrusion:
                    var cached = extrusion.GetMesh(MeshType.Render);
                    if (cached != null && cached.Faces.Count > 0)
                    {
                        var c = cached.DuplicateMesh();
                        return () => new[] { ToRaw(c) };
                    }
                    return MeshOnDemand(extrusion.ToBrep(false), parameters);
                case SubD subd:
                    var display = obj.GetMeshes(MeshType.Render).Where(m => m != null && m.Faces.Count > 0).Select(m => m.DuplicateMesh()).ToList();
                    if (display.Count > 0) return () => display.Select(ToRaw).ToList();
                    var subdCopy = (SubD)subd.Duplicate();
                    return () => Mesh.CreateFromSubD(subdCopy, SubDDisplayDensity) is { } m ? new[] { ToRaw(m) } : Array.Empty<RawMesh>();
                case Surface surface:
                    return MeshOnDemand(surface.ToBrep(), parameters);
                default:
                    return null;  // curves, points, annotations, hatches: not part of the model
            }
        }

        /// <summary>Display density of a SubD meshed by the plugin (Rhino's default for a shaded view).</summary>
        private const int SubDDisplayDensity = 4;

        private static Func<IReadOnlyList<RawMesh>> MeshOnDemand(Brep? brep, MeshingParameters parameters)
        {
            if (brep == null) return () => Array.Empty<RawMesh>();
            return () => (Mesh.CreateFromBrep(brep, parameters) ?? Array.Empty<Mesh>())
                .Where(m => m != null && m.Faces.Count > 0).Select(ToRaw).ToList();
        }

        /// <summary>Double-precision vertices when the mesh has them, else the single-precision ones widened.</summary>
        public static RawMesh ToRaw(Mesh mesh)
        {
            var vertices = mesh.Vertices;
            int n = vertices.Count;
            var positions = new double[n * 3];
            if (vertices.UseDoublePrecisionVertices)
            {
                for (int i = 0; i < n; i++)
                {
                    var p = vertices.Point3dAt(i);
                    positions[3 * i] = p.X; positions[3 * i + 1] = p.Y; positions[3 * i + 2] = p.Z;
                }
            }
            else
            {
                for (int i = 0; i < n; i++)
                {
                    var p = vertices[i];
                    positions[3 * i] = p.X; positions[3 * i + 1] = p.Y; positions[3 * i + 2] = p.Z;
                }
            }
            var faces = new (int, int, int, int)[mesh.Faces.Count];
            for (int i = 0; i < faces.Length; i++)
            {
                var f = mesh.Faces[i];
                faces[i] = (f.A, f.B, f.C, f.D);
            }
            return RawMesh.FromFaces(positions, faces);
        }

        public static double[] Matrix(Transform t)
        {
            var m = new double[16];
            for (int row = 0; row < 4; row++)
                for (int col = 0; col < 4; col++)
                    m[row * 4 + col] = t[row, col];
            return m;
        }
    }
}
