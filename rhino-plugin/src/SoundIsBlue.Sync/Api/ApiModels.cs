using System.Collections.Generic;
using System.Text.Json.Serialization;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Api
{
    // Bodies of /api/plugin/* (docs/reference/plugin-protocol.md). Field names are the protocol's.

    public sealed record PairRequest(
        [property: JsonPropertyName("code")] string Code,
        [property: JsonPropertyName("device_name")] string DeviceName);

    public sealed record PairResponse(
        [property: JsonPropertyName("token")] string Token,
        [property: JsonPropertyName("device_id")] string? DeviceId);

    public sealed record ProjectInfo(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("model_revision")] int? ModelRevision);

    public sealed record CreateProjectRequest([property: JsonPropertyName("name")] string Name);

    public sealed record ModelHead(
        [property: JsonPropertyName("revision")] int? Revision,
        [property: JsonPropertyName("objects")] Dictionary<string, string> Objects);

    public sealed record HashesRequest([property: JsonPropertyName("hashes")] IReadOnlyList<string> Hashes);

    public sealed record MissingResponse([property: JsonPropertyName("missing")] List<string> Missing);

    public sealed class RevisionRequest
    {
        [JsonPropertyName("base_revision")] public int? BaseRevision { get; init; }
        [JsonPropertyName("layers")] public IReadOnlyList<SyncLayer> Layers { get; init; } = new List<SyncLayer>();
        [JsonPropertyName("upserts")] public IReadOnlyList<SyncObject> Upserts { get; init; } = new List<SyncObject>();
        [JsonPropertyName("deletes")] public IReadOnlyList<string> Deletes { get; init; } = new List<string>();
        [JsonPropertyName("full")] public bool Full { get; init; }
        [JsonPropertyName("units")] public string? Units { get; init; }
        [JsonPropertyName("doc_name")] public string? DocName { get; init; }
        [JsonPropertyName("warnings")] public IReadOnlyList<SyncWarning> Warnings { get; init; } = new List<SyncWarning>();

        [JsonIgnore] public bool HasChanges => Full || Upserts.Count > 0 || Deletes.Count > 0;
    }

    public sealed record RevisionResponse([property: JsonPropertyName("revision")] int Revision);
}
