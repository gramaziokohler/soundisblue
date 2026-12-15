using System;
using System.Collections.Generic;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>One manifest object a document object gives: the object itself, or one member of a block instance.
    /// <see cref="Meshes"/> runs off the UI thread and returns the meshes in document units, before the transform.</summary>
    public sealed class SourcePart
    {
        public string Id { get; init; } = "";
        public string Name { get; init; } = "";
        public string LayerId { get; init; } = "";
        public string SourceType { get; init; } = "";
        public bool Visible { get; init; } = true;
        /// <summary>Block placement, row-major 4×4; null for a top-level object.</summary>
        public double[]? Transform { get; init; }
        /// <summary>The face meshes in face order; empty when the object has none.</summary>
        public Func<IReadOnlyList<RawMesh>> Meshes { get; init; } = () => Array.Empty<RawMesh>();
    }

    /// <summary>A document object and what it gives now; no parts when it was deleted, hidden or has no surface.</summary>
    public sealed record SourceItem(Guid SourceId, IReadOnlyList<SourcePart> Parts);

    /// <summary>What the plugin read from the document on the UI thread.</summary>
    public sealed class DocumentSnapshot
    {
        public IReadOnlyList<SyncLayer> Layers { get; init; } = Array.Empty<SyncLayer>();
        /// <summary>A key of <see cref="Units"/>, or null when the document has a unit the import refuses.</summary>
        public string? Units { get; init; }
        public string DocumentName { get; init; } = "";
        public IReadOnlyList<SourceItem> Items { get; init; } = Array.Empty<SourceItem>();
    }

    /// <summary>The Rhino side: reads objects from the document. Called on the UI thread.</summary>
    public interface IDocumentSource
    {
        /// <param name="ids">dirty objects; ignored when <paramref name="all"/></param>
        /// <param name="all">every object of the document (full reconcile)</param>
        DocumentSnapshot Collect(IReadOnlyCollection<Guid> ids, bool all);
    }
}
