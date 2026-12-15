using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using SoundIsBlue.Sync.Mesh;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>The framing of a blob transfer, the same as the download (<c>POST …/model/meshes</c>): per blob
    /// 16 raw hash bytes, uint32 little-endian length, the blob.</summary>
    public static class BlobBatches
    {
        public const int FrameHeaderBytes = Sbm1.HashBytes + 4;

        public static int FrameSize(byte[] blob) => FrameHeaderBytes + blob.Length;

        /// <summary>Batches in the given order, each at most <paramref name="maxBytes"/> with headers. A blob larger
        /// than the limit goes alone in its batch; the server decides whether it takes it.</summary>
        public static List<List<KeyValuePair<string, byte[]>>> Split(IEnumerable<KeyValuePair<string, byte[]>> blobs, int maxBytes)
        {
            var batches = new List<List<KeyValuePair<string, byte[]>>>();
            var current = new List<KeyValuePair<string, byte[]>>();
            long size = 0;
            foreach (var blob in blobs)
            {
                int frame = FrameSize(blob.Value);
                if (current.Count > 0 && size + frame > maxBytes)
                {
                    batches.Add(current);
                    current = new List<KeyValuePair<string, byte[]>>();
                    size = 0;
                }
                current.Add(blob);
                size += frame;
            }
            if (current.Count > 0) batches.Add(current);
            return batches;
        }

        public static byte[] Encode(IReadOnlyList<KeyValuePair<string, byte[]>> batch)
        {
            long total = 0;
            foreach (var b in batch) total += FrameSize(b.Value);
            var bytes = new byte[total];
            int offset = 0;
            foreach (var (hash, blob) in batch)
            {
                Sbm1.HashToBytes(hash).CopyTo(bytes, offset);
                BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(offset + Sbm1.HashBytes), (uint)blob.Length);
                blob.CopyTo(bytes, offset + FrameHeaderBytes);
                offset += FrameSize(blob);
            }
            return bytes;
        }

        /// <summary>The frames of a batch; used by the tests' fake server.</summary>
        public static List<KeyValuePair<string, byte[]>> Decode(byte[] bytes)
        {
            var result = new List<KeyValuePair<string, byte[]>>();
            int offset = 0;
            while (offset < bytes.Length)
            {
                if (offset + FrameHeaderBytes > bytes.Length) throw new FormatException("truncated frame header");
                string hash = Convert.ToHexString(bytes, offset, Sbm1.HashBytes).ToLowerInvariant();
                int length = (int)BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(offset + Sbm1.HashBytes));
                if (offset + FrameHeaderBytes + length > bytes.Length) throw new FormatException("truncated frame");
                result.Add(new(hash, bytes.AsSpan(offset + FrameHeaderBytes, length).ToArray()));
                offset += FrameHeaderBytes + length;
            }
            return result;
        }
    }
}
