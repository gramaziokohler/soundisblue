using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Sync;

namespace SoundIsBlue.Sync.Tests
{
    /// <summary>An in-memory /api/plugin server that follows docs/reference/plugin-protocol.md, behind an
    /// HttpMessageHandler so the real <c>PluginApi</c> talks HTTP to it. Knobs inject the failures.</summary>
    public sealed class FakePluginServer : HttpMessageHandler
    {
        public const string PairCode = "ABCD2345";
        public const string Token = "device-token-1";

        public readonly Dictionary<string, string> Projects = new();
        public readonly Dictionary<string, byte[]> Blobs = new();
        public readonly Dictionary<string, JsonObject> Head = new();  // id -> object
        public JsonArray Layers = new();
        public int? Revision;
        public readonly List<JsonObject> Pushes = new();
        public readonly List<string> Requests = new();
        public int UploadCount;
        public bool SessionActive;
        /// <summary>The next requests fail like a closed port.</summary>
        public int NetworkFailures;
        /// <summary>The next revision push answers this status and code instead.</summary>
        public (int Status, string Code)? NextPushError;

        /// <summary>A browser upload: a new head the plugin does not know.</summary>
        public void ExternalCommit()
        {
            Revision = (Revision ?? 0) + 1;
            Head.Clear();
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            string path = request.RequestUri!.AbsolutePath.TrimStart('/');
            Requests.Add($"{request.Method} {path}");
            if (NetworkFailures > 0)
            {
                NetworkFailures--;
                throw new HttpRequestException("connection refused");
            }
            byte[] body = request.Content == null ? Array.Empty<byte>() : await request.Content.ReadAsByteArrayAsync(ct);
            if (path == "api/plugin/pair")
            {
                var pair = JsonNode.Parse(body)!;
                return pair["code"]!.GetValue<string>() == PairCode
                    ? Json(200, new JsonObject { ["token"] = Token, ["device_id"] = "d1" })
                    : Error(400, "invalid_code", "The code is wrong or expired.");
            }
            if (request.Headers.Authorization?.Parameter != Token) return Error(401, "unauthorized", "Unknown device token.");

            var parts = path.Split('/');
            if (path == "api/plugin/projects" && request.Method == HttpMethod.Get)
                return Json(200, new JsonArray(Projects.Select(p => (JsonNode)new JsonObject { ["id"] = p.Key, ["name"] = p.Value, ["model_revision"] = Revision }).ToArray()));
            if (path == "api/plugin/projects" && request.Method == HttpMethod.Post)
            {
                string id = $"p{Projects.Count + 1}";
                Projects[id] = JsonNode.Parse(body)!["name"]!.GetValue<string>();
                return Json(201, new JsonObject { ["id"] = id, ["name"] = Projects[id], ["model_revision"] = null });
            }
            if (parts.Length < 5 || !Projects.ContainsKey(parts[3])) return Error(404, "not_found", "No such project.");
            string rest = string.Join('/', parts.Skip(4));
            switch (rest)
            {
                case "session":
                    if (request.Method == HttpMethod.Delete) return new HttpResponseMessage(HttpStatusCode.NoContent);
                    return SessionActive ? Error(409, "session_active", "Another Rhino is live.") : new HttpResponseMessage(HttpStatusCode.NoContent);
                case "model/head":
                    return Json(200, new JsonObject
                    {
                        ["revision"] = Revision,
                        ["objects"] = new JsonObject(Head.Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)kv.Value["mesh"]!.GetValue<string>()))),
                    });
                case "model/blobs/missing":
                    var hashes = JsonNode.Parse(body)!["hashes"]!.AsArray().Select(h => h!.GetValue<string>());
                    return Json(200, new JsonObject { ["missing"] = new JsonArray(hashes.Where(h => !Blobs.ContainsKey(h)).Select(h => (JsonNode)h).ToArray()) });
                case "model/blobs":
                    UploadCount++;
                    foreach (var (hash, blob) in BlobBatches.Decode(body))
                    {
                        if (Sbm1.Hash(blob) != hash) return Error(400, "bad_hash", "A blob does not match its hash.");
                        Blobs[hash] = blob;
                    }
                    return new HttpResponseMessage(HttpStatusCode.NoContent);
                case "model/revisions":
                    return PushRevision(JsonNode.Parse(body)!.AsObject());
            }
            return Error(404, "not_found", rest);
        }

        private HttpResponseMessage PushRevision(JsonObject push)
        {
            if (SessionActive) return Error(409, "session_active", "Another Rhino is live.");
            if (NextPushError is { } error)
            {
                NextPushError = null;
                return Error(error.Status, error.Code, error.Code);
            }
            int? baseRevision = push["base_revision"]?.GetValue<int>();
            if (baseRevision != Revision) return Error(409, "stale_base", "The head moved.", Revision);
            var upserts = push["upserts"]!.AsArray().Select(o => o!.AsObject()).ToList();
            if (upserts.Any(o => !Blobs.ContainsKey(o["mesh"]!.GetValue<string>())))
                return Error(400, "missing_blobs", "Upload the blobs first.");
            Pushes.Add(push);
            if (push["full"]!.GetValue<bool>()) Head.Clear();
            foreach (var id in push["deletes"]!.AsArray()) Head.Remove(id!.GetValue<string>());
            foreach (var o in upserts) Head[o["id"]!.GetValue<string>()] = (JsonObject)o.DeepClone();
            Layers = (JsonArray)push["layers"]!.DeepClone();
            Revision = (Revision ?? 0) + 1;
            return Json(201, new JsonObject { ["revision"] = Revision });
        }

        private static HttpResponseMessage Json(int status, JsonNode body) => new((HttpStatusCode)status)
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
        };

        private static HttpResponseMessage Error(int status, string code, string message, int? revision = null)
        {
            var detail = new JsonObject { ["code"] = code, ["message"] = message };
            if (revision.HasValue) detail["revision"] = revision;
            return Json(status, new JsonObject { ["detail"] = detail });
        }
    }
}
