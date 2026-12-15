using System;
using System.Collections.Generic;

namespace SoundIsBlue.Sync.Mesh
{
    /// <summary>
    /// The import's mesh rules (backend/services/model_import/normalize.py, docs/reference/model-format.md), with the
    /// same arithmetic in the same order, so that equal geometry gives equal bytes and so the same hash.
    /// Matrices are 4×4, row-major: <c>m[row * 4 + col]</c>.
    /// </summary>
    public static class MeshRules
    {
        public static double[] Identity()
        {
            var m = new double[16];
            m[0] = m[5] = m[10] = m[15] = 1.0;
            return m;
        }

        /// <summary><c>x' = x·m00 + y·m01 + z·m02 + m03</c>, left to right (normalize.transform_points).</summary>
        public static double[] TransformPoints(double[] m, double[] positions)
        {
            var result = new double[positions.Length];
            for (int i = 0; i < positions.Length; i += 3)
            {
                double x = positions[i], y = positions[i + 1], z = positions[i + 2];
                for (int row = 0; row < 3; row++)
                {
                    int r = row * 4;
                    result[i + row] = x * m[r] + y * m[r + 1] + z * m[r + 2] + m[r + 3];
                }
            }
            return result;
        }

        /// <summary>The matrix that applies <paramref name="inner"/> first: the sum over i of outer[:, i] · inner[i],
        /// accumulated from zero as Python's <c>sum</c> does (normalize.compose).</summary>
        public static double[] Compose(double[] outer, double[] inner)
        {
            var result = new double[16];
            for (int row = 0; row < 4; row++)
            {
                for (int col = 0; col < 4; col++)
                {
                    double acc = 0.0;
                    for (int i = 0; i < 4; i++) acc += outer[row * 4 + i] * inner[i * 4 + col];
                    result[row * 4 + col] = acc;
                }
            }
            return result;
        }

        /// <summary>A negative determinant of the 3×3 part turns triangles over.</summary>
        public static bool IsMirrored(double[] m)
        {
            double det = m[0] * (m[5] * m[10] - m[6] * m[9])
                       - m[1] * (m[4] * m[10] - m[6] * m[8])
                       + m[2] * (m[4] * m[9] - m[5] * m[8]);
            return det < 0;
        }

        public static int[] FlipWinding(int[] triangles)
        {
            var result = new int[triangles.Length];
            for (int i = 0; i < triangles.Length; i += 3)
            {
                result[i] = triangles[i + 2];
                result[i + 1] = triangles[i + 1];
                result[i + 2] = triangles[i];
            }
            return result;
        }

        /// <summary>The mesh of a block member placed by <paramref name="transform"/>, or the mesh itself.</summary>
        public static RawMesh Place(RawMesh mesh, double[]? transform)
        {
            if (transform == null) return mesh;
            var positions = TransformPoints(transform, mesh.Positions);
            var triangles = IsMirrored(transform) ? FlipWinding(mesh.Triangles) : mesh.Triangles;
            return new RawMesh(positions, triangles);
        }

        /// <summary>normalize.clean_mesh: drops triangles with a coordinate that is not finite and triangles whose
        /// cross product is exactly zero, then the vertices nothing uses; the order of the rest is kept.</summary>
        public static CleanResult Clean(RawMesh mesh)
        {
            var p = mesh.Positions;
            var t = mesh.Triangles;
            int nVertices = mesh.VertexCount;
            for (int i = 0; i < t.Length; i++)
            {
                if (t[i] < 0 || t[i] >= nVertices)
                    throw new InvalidOperationException("a face uses a vertex that does not exist");
            }
            var finiteVertex = new bool[nVertices];
            for (int v = 0; v < nVertices; v++)
                finiteVertex[v] = double.IsFinite(p[3 * v]) && double.IsFinite(p[3 * v + 1]) && double.IsFinite(p[3 * v + 2]);

            var kept = new List<int>(t.Length);
            int nInvalid = 0;
            for (int i = 0; i < t.Length; i += 3)
            {
                int a = t[i], b = t[i + 1], c = t[i + 2];
                if (!(finiteVertex[a] && finiteVertex[b] && finiteVertex[c])) { nInvalid++; continue; }
                if (IsZeroArea(p, a, b, c)) continue;
                kept.Add(a); kept.Add(b); kept.Add(c);
            }

            var used = new bool[nVertices];
            foreach (int v in kept) used[v] = true;
            var newIndex = new int[nVertices];
            int nUsed = 0;
            for (int v = 0; v < nVertices; v++) newIndex[v] = used[v] ? nUsed++ : -1;
            var positions = new double[nUsed * 3];
            for (int v = 0; v < nVertices; v++)
            {
                if (!used[v]) continue;
                int n = newIndex[v];
                positions[3 * n] = p[3 * v];
                positions[3 * n + 1] = p[3 * v + 1];
                positions[3 * n + 2] = p[3 * v + 2];
            }
            var triangles = new int[kept.Count];
            for (int i = 0; i < kept.Count; i++) triangles[i] = newIndex[kept[i]];
            return new CleanResult(new RawMesh(positions, triangles), nInvalid);
        }

        /// <summary><c>np.cross(b - a, c - a).any()</c> is false: the same products and differences as numpy.</summary>
        private static bool IsZeroArea(double[] p, int a, int b, int c)
        {
            double u0 = p[3 * b] - p[3 * a], u1 = p[3 * b + 1] - p[3 * a + 1], u2 = p[3 * b + 2] - p[3 * a + 2];
            double v0 = p[3 * c] - p[3 * a], v1 = p[3 * c + 1] - p[3 * a + 1], v2 = p[3 * c + 2] - p[3 * a + 2];
            double c0 = u1 * v2 - u2 * v1;
            double c1 = u2 * v0 - u0 * v2;
            double c2 = u0 * v1 - u1 * v0;
            // NaN counts as non-zero in numpy's any(); the finite check above has removed those already.
            return c0 == 0.0 && c1 == 0.0 && c2 == 0.0;
        }

        /// <summary>Every coordinate times the unit scale, plus zero, which turns −0.0 into 0.0 (to_metres_z_up).
        /// Rhino is Z up: no axis swap.</summary>
        public static RawMesh ToMetres(RawMesh mesh, double scaleToMetres)
        {
            var positions = new double[mesh.Positions.Length];
            for (int i = 0; i < positions.Length; i++) positions[i] = mesh.Positions[i] * scaleToMetres + 0.0;
            return new RawMesh(positions, mesh.Triangles);
        }

        /// <summary>min x, y, z, max x, y, z of the positions (converted.py).</summary>
        public static double[] BoundingBox(RawMesh mesh)
        {
            var box = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            var p = mesh.Positions;
            for (int i = 0; i < p.Length; i += 3)
            {
                for (int k = 0; k < 3; k++)
                {
                    box[k] = Math.Min(box[k], p[i + k]);
                    box[k + 3] = Math.Max(box[k + 3], p[i + k]);
                }
            }
            return box;
        }
    }

    public readonly struct CleanResult
    {
        public CleanResult(RawMesh mesh, int invalidTriangles)
        {
            Mesh = mesh;
            InvalidTriangles = invalidTriangles;
        }

        public RawMesh Mesh { get; }
        public int InvalidTriangles { get; }
    }
}
