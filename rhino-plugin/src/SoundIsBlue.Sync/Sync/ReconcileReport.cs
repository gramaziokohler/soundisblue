using System.Collections.Generic;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>A full reconcile against the head: objects whose mesh the app already has under the same id
    /// (for a document first uploaded as .3dm, the measure of mesh parity with the import), objects with the same
    /// id and another mesh, new objects, and head objects the document no longer has.</summary>
    public sealed record ReconcileReport(int Objects, int SameMesh, int OtherMesh, int New, int Removed)
    {
        public static ReconcileReport Compare(IReadOnlyList<SyncObject> objects, IReadOnlyDictionary<string, string> head)
        {
            int same = 0, other = 0, added = 0;
            var seen = new HashSet<string>();
            foreach (var obj in objects)
            {
                seen.Add(obj.Id);
                if (!head.TryGetValue(obj.Id, out var hash)) added++;
                else if (hash == obj.Mesh) same++;
                else other++;
            }
            int removed = 0;
            foreach (var id in head.Keys) if (!seen.Contains(id)) removed++;
            return new ReconcileReport(objects.Count, same, other, added, removed);
        }

        public string Describe() =>
            $"{Objects} objects, {SameMesh} unchanged in the app, {OtherMesh} with a different mesh, {New} new, {Removed} removed";
    }
}
