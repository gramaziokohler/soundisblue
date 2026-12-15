using System;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>Paths and limits of docs/reference/plugin-protocol.md, in one place.</summary>
    public static class PluginRoutes
    {
        public const string DefaultServer = "http://localhost:8000";
        /// <summary>Where the browser opens a project (plugin-protocol.md § Projects).</summary>
        public const string DefaultAppAddress = "http://localhost:3000";
        public const string Pair = "api/plugin/pair";
        public const string Projects = "api/plugin/projects";
        private static string Project(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}";
        public static string Session(string projectId) => $"{Project(projectId)}/session";
        public static string Session(string projectId, string sessionId) => $"{Project(projectId)}/session/{Uri.EscapeDataString(sessionId)}";
        public static string Head(string projectId) => $"{Project(projectId)}/model/head";
        public static string MissingBlobs(string projectId) => $"{Project(projectId)}/model/blobs/missing";
        public static string Blobs(string projectId) => $"{Project(projectId)}/model/blobs";
        public static string Revisions(string projectId) => $"{Project(projectId)}/model/revisions";
        public static string OpenInApp(string projectId) => $"{DefaultAppAddress}/?project={Uri.EscapeDataString(projectId)}";

        /// <summary>Bytes of one blob upload, frame headers included (PLUGIN_BLOB_BATCH_BYTES).</summary>
        public const int UploadBatchMaxBytes = 32 * 1024 * 1024;
        /// <summary>Hashes per <c>blobs/missing</c> call.</summary>
        public const int MissingBatchMaxHashes = 50_000;
        /// <summary>Renew the live session this often, also when nothing changed.</summary>
        public static readonly TimeSpan Heartbeat = TimeSpan.FromSeconds(10);
        /// <summary>503 busy: retry after this, at most <see cref="BusyRetries"/> times, then pause.</summary>
        public static readonly TimeSpan BusyRetryDelay = TimeSpan.FromSeconds(2);
        public const int BusyRetries = 5;
        /// <summary>stale_base answers in a row before the plugin pauses.</summary>
        public const int StaleBaseRetries = 3;
        public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(60);
    }
}
