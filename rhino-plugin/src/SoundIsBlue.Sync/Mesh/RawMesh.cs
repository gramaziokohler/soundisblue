using System;
using System.Collections.Generic;

namespace SoundIsBlue.Sync.Mesh
{
    /// <summary>A triangle mesh as flat arrays: x, y, z per vertex and three vertex indices per triangle.</summary>
    public sealed class RawMesh
    {
        public RawMesh(double[] positions, int[] triangles)
        {
            if (positions.Length % 3 != 0) throw new ArgumentException("positions must hold x, y, z per vertex");
            if (triangles.Length % 3 != 0) throw new ArgumentException("triangles must hold three indices each");
            Positions = positions;
            Triangles = triangles;
        }

        public double[] Positions { get; }
        public int[] Triangles { get; }
        public int VertexCount => Positions.Length / 3;
        public int TriangleCount => Triangles.Length / 3;

        /// <summary>Rhino faces as (a, b, c, d), d == c for a triangle: a quad becomes (a, b, c), (c, d, a), as
        /// <c>MeshFaceList.ToIntArray(true)</c> splits it in the import.</summary>
        public static RawMesh FromFaces(double[] positions, IReadOnlyList<(int A, int B, int C, int D)> faces)
        {
            var triangles = new List<int>(faces.Count * 6);
            foreach (var (a, b, c, d) in faces)
            {
                triangles.Add(a); triangles.Add(b); triangles.Add(c);
                if (c != d)
                {
                    triangles.Add(c); triangles.Add(d); triangles.Add(a);
                }
            }
            return new RawMesh(positions, triangles.ToArray());
        }

        /// <summary>The meshes one after the other, as the import joins the render meshes of a Brep's faces.</summary>
        public static RawMesh Join(IReadOnlyList<RawMesh> meshes)
        {
            if (meshes.Count == 1) return meshes[0];
            int nPositions = 0, nTriangles = 0;
            foreach (var m in meshes) { nPositions += m.Positions.Length; nTriangles += m.Triangles.Length; }
            var positions = new double[nPositions];
            var triangles = new int[nTriangles];
            int p = 0, t = 0;
            foreach (var m in meshes)
            {
                int offset = p / 3;
                Array.Copy(m.Positions, 0, positions, p, m.Positions.Length);
                for (int i = 0; i < m.Triangles.Length; i++) triangles[t + i] = m.Triangles[i] + offset;
                p += m.Positions.Length;
                t += m.Triangles.Length;
            }
            return new RawMesh(positions, triangles);
        }
    }
}
