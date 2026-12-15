using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using SoundIsBlue.Sync.Auth;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;

namespace SoundIsBlue.Sync.Tests
{
    public sealed class FakeClock : IClock
    {
        public DateTime UtcNow { get; set; } = new(2026, 12, 15, 12, 0, 0, DateTimeKind.Utc);
        public void Advance(double ms) => UtcNow = UtcNow.AddMilliseconds(ms);
    }

    public sealed class ListLog : ISyncLog
    {
        public readonly ConcurrentQueue<string> Lines = new();
        public void Message(string text) => Lines.Enqueue(text);
    }

    /// <summary>A document: objects by GUID, each giving its parts; a box per object by default.</summary>
    public sealed class FakeDocument : IDocumentSource
    {
        public readonly Dictionary<Guid, List<SourcePart>> Objects = new();
        public List<SyncLayer> Layers = new() { new SyncLayer("l1", "Walls", "Walls", null, true) };
        public string? Units = "m";
        public int CollectCount;
        public bool LastCollectAll;

        public static RawMesh Box(double x, double size = 1.0)
        {
            var p = new double[] { x, 0, 0, x + size, 0, 0, x + size, size, 0, x, size, 0 };
            return new RawMesh(p, new[] { 0, 1, 2, 0, 2, 3 });
        }

        public Guid Add(double x, string name = "wall", string layer = "l1")
        {
            var id = Guid.NewGuid();
            Set(id, x, name, layer);
            return id;
        }

        public void Set(Guid id, double x, string name = "wall", string layer = "l1", bool visible = true)
        {
            var mesh = Box(x);
            Objects[id] = new List<SourcePart>
            {
                new() { Id = StableIds.Of(id), Name = name, LayerId = layer, SourceType = "Brep", Visible = visible, Meshes = () => new[] { mesh } },
            };
        }

        public DocumentSnapshot Collect(IReadOnlyCollection<Guid> ids, bool all)
        {
            CollectCount++;
            LastCollectAll = all;
            var keys = all ? Objects.Keys.ToList() : ids.ToList();
            return new DocumentSnapshot
            {
                Layers = Layers.ToList(),
                Units = Units,
                DocumentName = "hall.3dm",
                Items = keys.Select(k => new SourceItem(k, Objects.TryGetValue(k, out var parts) ? parts : new List<SourcePart>())).ToList(),
            };
        }
    }

    public sealed class MemorySettings : ISettingsBag
    {
        public readonly Dictionary<string, string?> Values = new();
        public string? Get(string key) => Values.TryGetValue(key, out var v) ? v : null;
        public void Set(string key, string? value) => Values[key] = value;
    }

    public sealed class XorProtector : ISecretProtector
    {
        public byte[] Protect(byte[] plain) => plain.Select(b => (byte)(b ^ 0x5A)).ToArray();
        public byte[] Unprotect(byte[] protectedBytes) => Protect(protectedBytes);
    }
}
