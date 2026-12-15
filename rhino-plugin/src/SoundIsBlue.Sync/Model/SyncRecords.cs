using System;
using System.Linq;
using System.Text.Json.Serialization;

namespace SoundIsBlue.Sync.Model
{
    /// <summary>One layer of the manifest (ModelLayer in backend/models/schemas.py).</summary>
    public sealed record SyncLayer(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("path")] string Path,
        [property: JsonPropertyName("parent")] string? Parent,
        [property: JsonPropertyName("visible")] bool Visible);

    /// <summary>One object of the manifest (ModelObject in backend/models/schemas.py). The push sends no counts and
    /// no bounding box: the server reads them from the blob (PluginObject); the plugin keeps them for its own use.</summary>
    public sealed class SyncObject : IEquatable<SyncObject>
    {
        [JsonPropertyName("id")] public string Id { get; init; } = "";
        [JsonPropertyName("name")] public string Name { get; init; } = "";
        [JsonPropertyName("layer")] public string Layer { get; init; } = "";
        [JsonPropertyName("mesh")] public string Mesh { get; init; } = "";
        [JsonIgnore] public int NVertices { get; init; }
        [JsonIgnore] public int NTriangles { get; init; }
        [JsonIgnore] public double[] Bbox { get; init; } = new double[6];
        [JsonPropertyName("source_type")] public string SourceType { get; init; } = "";
        [JsonPropertyName("visible")] public bool Visible { get; init; } = true;

        public bool Equals(SyncObject? other) =>
            other != null && Id == other.Id && Name == other.Name && Layer == other.Layer && Mesh == other.Mesh
            && NVertices == other.NVertices && NTriangles == other.NTriangles && SourceType == other.SourceType
            && Visible == other.Visible && Bbox.SequenceEqual(other.Bbox);

        public override bool Equals(object? obj) => Equals(obj as SyncObject);
        public override int GetHashCode() => HashCode.Combine(Id, Mesh, Name, Layer, Visible);
    }

    /// <summary>A manifest object and its SBM1 blob.</summary>
    public sealed record MeshedObject(SyncObject Object, byte[] Blob);

    /// <summary>Something the plugin left out, like the import's warnings (docs/reference/model-format.md).</summary>
    public sealed record SyncWarning(
        [property: JsonPropertyName("code")] string Code,
        [property: JsonPropertyName("object_id")] string? ObjectId,
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("layer")] string? Layer,
        [property: JsonPropertyName("source_type")] string? SourceType);
}
