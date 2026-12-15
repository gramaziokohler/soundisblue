using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

namespace SoundIsBlue.Sync.Model
{
    /// <summary>Object ids (docs/reference/model-format.md § Ids; backend/services/model_import/stable_ids.py).
    /// A Rhino object keeps its own GUID; a block member gets uuid5(NS, "instance/…/member").</summary>
    public static class StableIds
    {
        public const string Namespace = "8d8e0f05-4be8-54b4-93ff-690841510427";

        public static string Of(Guid rhinoId) => rhinoId.ToString("D").ToLowerInvariant();

        /// <summary>Id of an expanded block member: the GUIDs from the top-level instance down to the member.</summary>
        public static string BlockMember(IEnumerable<Guid> path)
        {
            var parts = new List<string>();
            foreach (var g in path) parts.Add(Of(g));
            return Uuid5(string.Join("/", parts));
        }

        /// <summary>RFC 4122 version 5, as Python's <c>uuid.uuid5</c>; lowercase with hyphens.</summary>
        public static string Uuid5(string name)
        {
            byte[] ns = Convert.FromHexString(Namespace.Replace("-", ""));
            byte[] key = Encoding.UTF8.GetBytes(name);
            var input = new byte[ns.Length + key.Length];
            ns.CopyTo(input, 0);
            key.CopyTo(input, ns.Length);
            byte[] hash = SHA1.HashData(input);
            var bytes = new byte[16];
            Array.Copy(hash, bytes, 16);
            bytes[6] = (byte)((bytes[6] & 0x0F) | 0x50);
            bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
            string hex = Convert.ToHexString(bytes).ToLowerInvariant();
            return $"{hex[..8]}-{hex[8..12]}-{hex[12..16]}-{hex[16..20]}-{hex[20..]}";
        }
    }
}
