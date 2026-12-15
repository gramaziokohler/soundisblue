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

        public async Task StartSessionAsync(string projectId, string sessionId, string docName, CancellationToken ct = default) =>
            await Send<JsonElement?>(HttpMethod.Post, PluginRoutes.Session(projectId), JsonContent.Create(new SessionRequest(sessionId, docName)), ct);

        public async Task EndSessionAsync(string projectId, string sessionId, CancellationToken ct = default) =>
            await Send<JsonElement?>(HttpMethod.Delete, PluginRoutes.Session(projectId, sessionId), null, ct);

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

        /// <summary>plugin-protocol.md § Errors: <c>{"code", "detail", …}</c>; FastAPI's own 422 has a list as
        /// <c>detail</c> and no code.</summary>
        internal static ApiException ErrorFrom(HttpStatusCode status, string body)
        {
            string? code = null;
            string message = $"HTTP {(int)status}";
            int? revision = null;
            var hashes = new List<string>();
            try
            {
                using var doc = JsonDocument.Parse(body);
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Object)
                {
                    if (root.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String) code = c.GetString();
                    if (root.TryGetProperty("detail", out var d))
                    {
                        if (d.ValueKind == JsonValueKind.String) message = d.GetString() ?? message;
                        else if (d.ValueKind == JsonValueKind.Array) message = $"the request was not valid ({d.GetArrayLength()} errors, HTTP {(int)status})";
                    }
                    if (root.TryGetProperty("revision", out var r) && r.ValueKind == JsonValueKind.Number) revision = r.GetInt32();
                    if (root.TryGetProperty("hashes", out var h) && h.ValueKind == JsonValueKind.Array)
                        foreach (var e in h.EnumerateArray()) if (e.ValueKind == JsonValueKind.String) hashes.Add(e.GetString()!);
                }
            }
            catch (JsonException)
            {
                if (!string.IsNullOrWhiteSpace(body)) message = body.Length > 200 ? body[..200] : body;
            }
            return new ApiException((int)status, code, message) { HeadRevision = revision, Hashes = hashes };
        }

        public void Dispose()
        {
            if (_ownsClient) _http.Dispose();
        }
    }
}
