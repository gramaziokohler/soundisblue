using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>HTTP client of /api/plugin/*. Every call but <see cref="PairAsync"/> sends the device token.</summary>
    public sealed class PluginApi : IPluginApi, IDisposable
    {
        private static readonly JsonSerializerOptions Json = new() { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never };
        private readonly HttpClient _http;
        private readonly bool _ownsClient;

        public PluginApi(string serverAddress, string? token, HttpMessageHandler? handler = null)
        {
            _http = handler == null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
            _ownsClient = true;
            _http.BaseAddress = new Uri(serverAddress.TrimEnd('/') + "/");
            _http.Timeout = PluginRoutes.RequestTimeout;
            if (!string.IsNullOrEmpty(token))
                _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        public Task<PairResponse> PairAsync(string code, string deviceName, CancellationToken ct = default) =>
            Send<PairResponse>(HttpMethod.Post, PluginRoutes.Pair, JsonContent.Create(new PairRequest(code, deviceName)), ct);

        public async Task<IReadOnlyList<ProjectInfo>> ListProjectsAsync(CancellationToken ct = default) =>
            await Send<List<ProjectInfo>>(HttpMethod.Get, PluginRoutes.Projects, null, ct);

        public Task<ProjectInfo> CreateProjectAsync(string name, CancellationToken ct = default) =>
            Send<ProjectInfo>(HttpMethod.Post, PluginRoutes.Projects, JsonContent.Create(new CreateProjectRequest(name)), ct);

        public Task<ModelHead> GetHeadAsync(string projectId, CancellationToken ct = default) =>
            Send<ModelHead>(HttpMethod.Get, PluginRoutes.Head(projectId), null, ct);

        public async Task<IReadOnlyList<string>> MissingBlobsAsync(string projectId, IReadOnlyList<string> hashes, CancellationToken ct = default)
        {
            var response = await Send<MissingResponse>(
                HttpMethod.Post, PluginRoutes.MissingBlobs(projectId), JsonContent.Create(new HashesRequest(hashes)), ct);
            return response.Missing;
        }

        public async Task UploadBlobsAsync(string projectId, byte[] framedBatch, CancellationToken ct = default)
        {
            var content = new ByteArrayContent(framedBatch);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            await Send<JsonElement?>(HttpMethod.Put, PluginRoutes.Blobs(projectId), content, ct);
        }

        public Task<RevisionResponse> PushRevisionAsync(string projectId, RevisionRequest request, CancellationToken ct = default) =>
            Send<RevisionResponse>(HttpMethod.Post, PluginRoutes.Revisions(projectId), JsonContent.Create(request, options: Json), ct);

        public async Task SessionAsync(string projectId, bool active, string docName, CancellationToken ct = default)
        {
            var method = active ? HttpMethod.Post : HttpMethod.Delete;
            var body = active ? JsonContent.Create(new { doc_name = docName }) : null;
            await Send<JsonElement?>(method, PluginRoutes.Session(projectId), body, ct);
        }

        private async Task<T> Send<T>(HttpMethod method, string path, HttpContent? content, CancellationToken ct)
        {
            using var request = new HttpRequestMessage(method, path) { Content = content };
            HttpResponseMessage response;
            try
            {
                response = await _http.SendAsync(request, ct).ConfigureAwait(false);
            }
            catch (HttpRequestException e)
            {
                throw new NetworkException($"Sound is blue is not reachable at {_http.BaseAddress}", e);
            }
            catch (TaskCanceledException e) when (!ct.IsCancellationRequested)
            {
                throw new NetworkException($"Sound is blue did not answer in time ({_http.BaseAddress})", e);
            }
            using (response)
            {
                string body = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode) throw ErrorFrom(response.StatusCode, body);
                if (string.IsNullOrWhiteSpace(body)) return default!;
                return JsonSerializer.Deserialize<T>(body, Json)!;
            }
        }

        /// <summary>FastAPI errors are <c>{"detail": "…"}</c> or <c>{"detail": {"code": "…", …}}</c>; a 409 names the
        /// head as <c>revision</c>, at the top or inside <c>detail</c>.</summary>
        internal static ApiException ErrorFrom(HttpStatusCode status, string body)
        {
            string? code = null;
            string message = $"HTTP {(int)status}";
            int? revision = null;
            try
            {
                using var doc = JsonDocument.Parse(body);
                Read(doc.RootElement, ref code, ref message, ref revision);
                if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("detail", out var detail))
                    Read(detail, ref code, ref message, ref revision);
            }
            catch (JsonException)
            {
                if (!string.IsNullOrWhiteSpace(body)) message = body.Length > 200 ? body[..200] : body;
            }
            return new ApiException((int)status, code, message, revision);
        }

        private static void Read(JsonElement e, ref string? code, ref string message, ref int? revision)
        {
            if (e.ValueKind == JsonValueKind.String)
            {
                string s = e.GetString() ?? "";
                message = s;
                if (s is ErrorCodes.SessionActive or ErrorCodes.NeedsSpace) code = s;
                return;
            }
            if (e.ValueKind != JsonValueKind.Object) return;
            if (e.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String) code = c.GetString();
            if (e.TryGetProperty("error", out var er) && er.ValueKind == JsonValueKind.String) code ??= er.GetString();
            if (e.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String) message = m.GetString() ?? message;
            if (e.TryGetProperty("revision", out var r) && r.ValueKind == JsonValueKind.Number) revision = r.GetInt32();
        }

        public void Dispose()
        {
            if (_ownsClient) _http.Dispose();
        }
    }
}
