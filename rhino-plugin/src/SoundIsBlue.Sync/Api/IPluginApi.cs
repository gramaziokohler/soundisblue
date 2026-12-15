using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>The routes of /api/plugin/* the plugin calls. Errors: <see cref="ApiException"/>,
    /// <see cref="NetworkException"/>.</summary>
    public interface IPluginApi
    {
        Task<PairResponse> PairAsync(string code, string deviceName, CancellationToken ct = default);
        Task<IReadOnlyList<ProjectInfo>> ListProjectsAsync(CancellationToken ct = default);
        Task<ProjectInfo> CreateProjectAsync(string name, CancellationToken ct = default);
        Task<ModelHead> GetHeadAsync(string projectId, CancellationToken ct = default);
        Task<IReadOnlyList<string>> MissingBlobsAsync(string projectId, IReadOnlyList<string> hashes, CancellationToken ct = default);
        Task UploadBlobsAsync(string projectId, byte[] framedBatch, CancellationToken ct = default);
        Task<RevisionResponse> PushRevisionAsync(string projectId, RevisionRequest request, CancellationToken ct = default);
        /// <summary>Keeps this Rhino's live session; ends it with <paramref name="active"/> false.</summary>
        Task SessionAsync(string projectId, bool active, string docName, CancellationToken ct = default);
    }
}
