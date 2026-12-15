using System;
using System.Collections.Generic;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>What the server has from this session: the head, the objects and layers as last pushed, and which
    /// object ids each document object gave (a block instance gives one per member).</summary>
    public sealed class SyncState
    {
        public int? HeadRevision { get; set; }
        public Dictionary<string, SyncObject> Pushed { get; } = new();
        public Dictionary<Guid, HashSet<string>> EmittedBy { get; } = new();
        public IReadOnlyList<SyncLayer>? Layers { get; set; }

        public void Reset()
        {
            HeadRevision = null;
            Pushed.Clear();
            EmittedBy.Clear();
            Layers = null;
        }
    }
}
