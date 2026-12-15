using System;
using System.Collections.Generic;
using System.Linq;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>The objects a document object gives now (empty when deleted).</summary>
    public sealed record BuiltItem(Guid SourceId, IReadOnlyList<MeshedObject> Objects);

    /// <summary>A push and how the state looks once the server accepted it.</summary>
    public sealed class PlannedPush
    {
        public RevisionRequest Request { get; init; } = new();
        /// <summary>Blobs of the upserts, by hash.</summary>
        public Dictionary<string, byte[]> Blobs { get; init; } = new();
        public Dictionary<Guid, HashSet<string>> EmittedBy { get; init; } = new();
        /// <summary>The layer table the head has once this push is taken.</summary>
        public IReadOnlyList<SyncLayer> AllLayers { get; init; } = new List<SyncLayer>();
    }

    /// <summary>Builds revision requests: the delta against what was pushed, or a full reconcile.</summary>
    public static class RevisionDelta
    {
        /// <summary>Upserts for new or changed objects (mesh, name, layer, visibility); deletes for ids a changed
        /// document object no longer gives.</summary>
        /// <param name="layers">the whole layer table; sent only when it differs from the one last pushed</param>
        public static PlannedPush Incremental(
            SyncState state, string sessionId, IReadOnlyList<BuiltItem> items, IReadOnlyList<SyncLayer> layers, string? units)
        {
            var emitted = state.EmittedBy.ToDictionary(kv => kv.Key, kv => new HashSet<string>(kv.Value));
            var upserts = new Dictionary<string, SyncObject>();
            var blobs = new Dictionary<string, byte[]>();
            var removed = new HashSet<string>();
            foreach (var item in items)
            {
                var now = new HashSet<string>(item.Objects.Select(o => o.Object.Id));
                if (emitted.TryGetValue(item.SourceId, out var before)) removed.UnionWith(before.Except(now));
                if (now.Count > 0) emitted[item.SourceId] = now; else emitted.Remove(item.SourceId);
                foreach (var meshed in item.Objects)
                {
                    var obj = meshed.Object;
                    if (state.Pushed.TryGetValue(obj.Id, out var old) && old.Equals(obj)) continue;
                    upserts[obj.Id] = obj;
                    blobs[obj.Mesh] = meshed.Blob;
                }
            }
            // An id that moved to another document object (it cannot for GUIDs, but stays safe) is not deleted.
            var stillGiven = new HashSet<string>(emitted.Values.SelectMany(s => s));
            var deletes = removed.Where(id => !stillGiven.Contains(id) && state.Pushed.ContainsKey(id)).OrderBy(id => id, StringComparer.Ordinal).ToList();
            return new PlannedPush
            {
                Request = new RevisionRequest
                {
                    SessionId = sessionId,
                    BaseRevision = state.HeadRevision ?? 0,
                    Layers = SameLayers(state.Layers, layers) ? null : layers,
                    Upserts = upserts.Values.ToList(),
                    Deletes = deletes,
                    Full = false,
                    Units = units,
                    Warnings = null,
                },
                AllLayers = layers,
                Blobs = blobs,
                EmittedBy = emitted,
            };
        }

        /// <summary>Every object of the document; the server replaces the head's objects with these.</summary>
        public static PlannedPush Full(
            int? headRevision, string sessionId, IReadOnlyList<BuiltItem> items, IReadOnlyList<SyncLayer> layers,
            string? units, IReadOnlyList<SyncWarning> warnings)
        {
            var objects = new Dictionary<string, SyncObject>();
            var blobs = new Dictionary<string, byte[]>();
            var emitted = new Dictionary<Guid, HashSet<string>>();
            foreach (var item in items)
            {
                if (item.Objects.Count == 0) continue;
                emitted[item.SourceId] = new HashSet<string>(item.Objects.Select(o => o.Object.Id));
                foreach (var meshed in item.Objects)
                {
                    objects[meshed.Object.Id] = meshed.Object;
                    blobs[meshed.Object.Mesh] = meshed.Blob;
                }
            }
            return new PlannedPush
            {
                Request = new RevisionRequest
                {
                    SessionId = sessionId,
                    BaseRevision = headRevision ?? 0,
                    Layers = layers,
                    Upserts = objects.Values.ToList(),
                    Deletes = new List<string>(),
                    Full = true,
                    Units = units,
                    Warnings = warnings,
                },
                AllLayers = layers,
                Blobs = blobs,
                EmittedBy = emitted,
            };
        }

        /// <summary>The state once the server took <paramref name="push"/> as <paramref name="revision"/>.</summary>
        public static void Apply(SyncState state, PlannedPush push, int revision)
        {
            state.HeadRevision = revision;
            if (push.Request.Full) state.Pushed.Clear();
            foreach (var id in push.Request.Deletes) state.Pushed.Remove(id);
            foreach (var obj in push.Request.Upserts) state.Pushed[obj.Id] = obj;
            state.EmittedBy.Clear();
            foreach (var (source, ids) in push.EmittedBy) state.EmittedBy[source] = ids;
            state.Layers = push.AllLayers;
        }

        /// <summary>A copy of the push without the given objects (their blob is too large to send).</summary>
        public static PlannedPush Without(PlannedPush push, ISet<string> objectIds)
        {
            var request = push.Request;
            return new PlannedPush
            {
                Request = new RevisionRequest
                {
                    SessionId = request.SessionId, BaseRevision = request.BaseRevision, Full = request.Full,
                    Units = request.Units, Layers = request.Layers, Deletes = request.Deletes, Warnings = request.Warnings,
                    Upserts = request.Upserts.Where(o => !objectIds.Contains(o.Id)).ToList(),
                },
                Blobs = push.Blobs,
                EmittedBy = push.EmittedBy.ToDictionary(kv => kv.Key, kv => new HashSet<string>(kv.Value.Where(id => !objectIds.Contains(id)))),
                AllLayers = push.AllLayers,
            };
        }

        private static bool SameLayers(IReadOnlyList<SyncLayer>? a, IReadOnlyList<SyncLayer> b) => a != null && a.SequenceEqual(b);
    }
}
