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
        public int BatchLimit = SoundIsBlue.Sync.Api.PluginRoutes.UploadBatchMaxBytes;
        public bool SessionActive;
        /// <summary>The project's live session id (null: none).</summary>
        public string? LiveSession;
        public readonly List<string> EndedSessions = new();
        /// <summary>The next calls answer 503 busy.</summary>
        public int BusyAnswers;
        /// <summary>The next push answers 409 missing_blobs for these hashes, after forgetting them.</summary>
        public List<string>? LoseBlobs;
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
            if (BusyAnswers > 0)
            {
                BusyAnswers--;
                return Error(503, "busy", "The server is busy.");
            }
            byte[] body = request.Content == null ? Array.Empty<byte>() : await request.Content.ReadAsByteArrayAsync(ct);
            if (path == "api/plugin/pair")
            {
                var pair = JsonNode.Parse(body)!;
                return pair["code"]!.GetValue<string>() == PairCode
                    ? Json(201, new JsonObject { ["token"] = Token, ["device_id"] = "d1", ["device_name"] = pair["device_name"]!.GetValue<string>() })
                    : Error(400, "invalid_code", "This code is not valid. Create a new one in the app.");
            }
            if (request.Headers.Authorization?.Parameter != Token) return Error(401, "unauthorized", "This device is not connected. Connect it again from the app.");

            var parts = path.Split('/');
            if (path == "api/plugin/projects" && request.Method == HttpMethod.Get)
                return Json(200, new JsonArray(Projects.Select(p => (JsonNode)new JsonObject { ["project_id"] = p.Key, ["name"] = p.Value, ["model_revision"] = Revision }).ToArray()));
            if (path == "api/plugin/projects" && request.Method == HttpMethod.Post)
            {
                string id = $"p{Projects.Count + 1}";
                Projects[id] = JsonNode.Parse(body)!["name"]!.GetValue<string>();
                return Json(201, new JsonObject { ["project_id"] = id, ["name"] = Projects[id], ["model_revision"] = null });
            }
            if (parts.Length < 5 || !Projects.ContainsKey(parts[3])) return Error(404, "not_found", "No such project.");
            string rest = string.Join('/', parts.Skip(4));
            if (rest.StartsWith("session/") && request.Method == HttpMethod.Delete)
            {
                string ended = rest["session/".Length..];
                EndedSessions.Add(ended);
                if (LiveSession == ended) LiveSession = null;
                return new HttpResponseMessage(HttpStatusCode.NoContent);
            }
            switch (rest)
            {
                case "session":
                    if (SessionActive) return Error(409, "session_active", "Rhino on OTHER-PC is live on this project (hall.3dm).");
                    LiveSession = JsonNode.Parse(body)!["session_id"]!.GetValue<string>();
                    return Json(200, new JsonObject { ["session_id"] = LiveSession, ["expires_in_s"] = 30, ["heartbeat_s"] = 10 });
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
                    if (body.Length > BatchLimit) return Error(413, "batch_too_large", "Too large.");
                    UploadCount++;
                    foreach (var (hash, blob) in BlobBatches.Decode(body))
                    {
                        if (Sbm1.Hash(blob) != hash) return Error(400, "invalid_blob", "A blob does not match its hash.");
                        Blobs[hash] = blob;
                    }
                    return Json(200, new JsonObject { ["stored"] = 1, ["received"] = 1 });
                case "model/revisions":
                    return PushRevision(JsonNode.Parse(body)!.AsObject());
            }
            return Error(404, "not_found", rest);
        }

        private HttpResponseMessage PushRevision(JsonObject push)
        {
            if (SessionActive) return Error(409, "session_active", "Rhino on OTHER-PC is live on this project (hall.3dm).");
            if (push["session_id"]?.GetValue<string>() is not { } session || session != LiveSession)
                return Error(409, "no_session", "The live session ended. Start it again.");
            if (NextPushError is { } error)
            {
                NextPushError = null;
                return Error(error.Status, error.Code, error.Code);
            }
            int baseRevision = push["base_revision"]!.GetValue<int>();
            if (baseRevision != (Revision ?? 0)) return Error(409, "stale_base", "The model changed in the app.", new JsonObject { ["revision"] = Revision });
            if (push.ContainsKey("doc_name") || push.ContainsKey("bbox")) return Error(422, "invalid_model", "unknown field");
            var upserts = push["upserts"]!.AsArray().Select(o => o!.AsObject()).ToList();
            if (upserts.Any(o => o.ContainsKey("bbox") || o.ContainsKey("n_vertices"))) return Error(422, "invalid_model", "counts are read from the blob");
            if (LoseBlobs != null)
            {
                foreach (var h in LoseBlobs) Blobs.Remove(h);
                LoseBlobs = null;
            }
            var missing = upserts.Select(o => o["mesh"]!.GetValue<string>()).Where(h => !Blobs.ContainsKey(h)).Distinct().ToList();
            if (missing.Count > 0)
                return Error(409, "missing_blobs", "Upload the blobs first.", new JsonObject { ["hashes"] = new JsonArray(missing.Select(h => (JsonNode)h).ToArray()) });
            bool full = push["full"]!.GetValue<bool>();
            if (full && push["deletes"]!.AsArray().Count > 0) return Error(422, "invalid_model", "deletes with full");
            if ((full || Revision == null) && push["layers"] is null) return Error(422, "invalid_model", "no layers");
            Pushes.Add(push);
            if (full) Head.Clear();
            foreach (var id in push["deletes"]!.AsArray()) Head.Remove(id!.GetValue<string>());
            foreach (var o in upserts) Head[o["id"]!.GetValue<string>()] = (JsonObject)o.DeepClone();
            if (push["layers"] is JsonArray layers) Layers = (JsonArray)layers.DeepClone();
            Revision = (Revision ?? 0) + 1;
            return Json(201, new JsonObject { ["revision"] = Revision, ["version"] = 1 });
        }

        private static HttpResponseMessage Json(int status, JsonNode body) => new((HttpStatusCode)status)
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
        };

        /// <summary>plugin-protocol.md § Errors: <c>{"code", "detail", …extra fields}</c>.</summary>
        private static HttpResponseMessage Error(int status, string code, string detail, JsonObject? extra = null)
        {
            var body = new JsonObject { ["code"] = code, ["detail"] = detail };
            if (extra != null) foreach (var (k, v) in extra.ToList()) { extra.Remove(k); body[k] = v; }
            return Json(status, body);
        }
    }
}
