using System.Collections.Generic;
using System.Text.Json.Serialization;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Api
{
    // Bodies of /api/plugin/* as docs/reference/plugin-protocol.md defines them. Field names are the protocol's.

    public sealed record PairRequest(
        [property: JsonPropertyName("code")] string Code,
        [property: JsonPropertyName("device_name")] string DeviceName);

    public sealed record PairResponse(
        [property: JsonPropertyName("token")] string Token,
        [property: JsonPropertyName("device_id")] string? DeviceId,
        [property: JsonPropertyName("device_name")] string? DeviceName);

    public sealed record ProjectInfo(
        [property: JsonPropertyName("project_id")] string Id,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("model_revision")] int? ModelRevision);

    public sealed record CreateProjectRequest([property: JsonPropertyName("name")] string Name);

    public sealed record ModelHead(
        [property: JsonPropertyName("revision")] int? Revision,
        [property: JsonPropertyName("objects")] Dictionary<string, string> Objects);

    public sealed record HashesRequest([property: JsonPropertyName("hashes")] IReadOnlyList<string> Hashes);

    public sealed record MissingResponse([property: JsonPropertyName("missing")] List<string> Missing);

    public sealed record SessionRequest(
        [property: JsonPropertyName("session_id")] string SessionId,
        [property: JsonPropertyName("doc_name")] string DocName);

    public sealed class RevisionRequest
    {
        [JsonPropertyName("session_id")] public string SessionId { get; init; } = "";
        /// <summary>The head this push builds on; 0 while the project has no model.</summary>
        [JsonPropertyName("base_revision")] public int BaseRevision { get; init; }
        [JsonPropertyName("full")] public bool Full { get; init; }
        [JsonPropertyName("units")] public string? Units { get; init; }
        /// <summary>The whole layer table, or null to keep the base revision's.</summary>
        [JsonPropertyName("layers")] public IReadOnlyList<SyncLayer>? Layers { get; init; }
        [JsonPropertyName("upserts")] public IReadOnlyList<SyncObject> Upserts { get; init; } = new List<SyncObject>();
        [JsonPropertyName("deletes")] public IReadOnlyList<string> Deletes { get; init; } = new List<string>();
        /// <summary>Objects the plugin could not mesh, or null to keep the base revision's.</summary>
        [JsonPropertyName("warnings")] public IReadOnlyList<SyncWarning>? Warnings { get; init; }

        [JsonIgnore] public bool HasChanges => Full || Upserts.Count > 0 || Deletes.Count > 0 || Layers != null;
    }

    public sealed record RevisionResponse(
        [property: JsonPropertyName("revision")] int Revision,
        [property: JsonPropertyName("version")] int Version);
}
