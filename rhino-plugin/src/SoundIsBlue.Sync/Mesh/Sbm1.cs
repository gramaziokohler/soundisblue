using System;
using System.Buffers.Binary;
using System.Security.Cryptography;

namespace SoundIsBlue.Sync.Mesh
{
    /// <summary>SBM1 mesh blobs (backend/utils/model_mesh.py): <c>"SBM1"</c>, uint32 nV, uint32 nT, float64 positions
    /// in metres Z up, uint32 triangles, little-endian. The hash is the first 32 hex characters of the blob's sha256.</summary>
    public static class Sbm1
    {
        public static readonly byte[] Magic = { (byte)'S', (byte)'B', (byte)'M', (byte)'1' };
        public const int HeaderBytes = 12;
        public const int HashChars = 32;
        public const int HashBytes = HashChars / 2;

        public static int BlobSize(int nVertices, int nTriangles) => HeaderBytes + nVertices * 24 + nTriangles * 12;

        public static byte[] Encode(RawMesh mesh)
        {
            var p = mesh.Positions;
            var t = mesh.Triangles;
            var blob = new byte[BlobSize(mesh.VertexCount, mesh.TriangleCount)];
            Magic.CopyTo(blob, 0);
            BinaryPrimitives.WriteUInt32LittleEndian(blob.AsSpan(4), (uint)mesh.VertexCount);
            BinaryPrimitives.WriteUInt32LittleEndian(blob.AsSpan(8), (uint)mesh.TriangleCount);
            int offset = HeaderBytes;
            for (int i = 0; i < p.Length; i++, offset += 8)
            {
                if (!double.IsFinite(p[i])) throw new ArgumentException("mesh positions must be finite");
                BinaryPrimitives.WriteDoubleLittleEndian(blob.AsSpan(offset), p[i]);
            }
            for (int i = 0; i < t.Length; i++, offset += 4)
            {
                if (t[i] < 0 || t[i] >= mesh.VertexCount) throw new ArgumentException("mesh triangle index out of range");
                BinaryPrimitives.WriteUInt32LittleEndian(blob.AsSpan(offset), (uint)t[i]);
            }
            return blob;
        }

        public static string Hash(byte[] blob) => Convert.ToHexString(SHA256.HashData(blob), 0, HashBytes).ToLowerInvariant();

        /// <summary>The 16 raw bytes a frame of the blob transfer starts with.</summary>
        public static byte[] HashToBytes(string hash) => Convert.FromHexString(hash);
    }
}
