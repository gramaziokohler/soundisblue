using System;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>Paths and limits of the protocol (docs/reference/plugin-protocol.md), in one place.</summary>
    public static class PluginRoutes
    {
        public const string DefaultServer = "http://localhost:8000";
        public const string Pair = "api/plugin/pair";
        public const string Projects = "api/plugin/projects";
        public static string Head(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}/model/head";
        public static string MissingBlobs(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}/model/blobs/missing";
        public static string Blobs(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}/model/blobs";
        public static string Revisions(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}/model/revisions";
        public static string Session(string projectId) => $"api/plugin/projects/{Uri.EscapeDataString(projectId)}/session";

        /// <summary>Bytes of one blob upload, frame headers included.</summary>
        public const int UploadBatchMaxBytes = 32 * 1024 * 1024;
        /// <summary>Hashes per <c>blobs/missing</c> request.</summary>
        public const int MissingBatchMaxHashes = 10_000;
        public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(60);
    }
}
