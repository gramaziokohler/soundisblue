using System;
using System.Collections.Generic;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>The server refused a call: <c>{"code": "…", "detail": "…", …}</c> (plugin-protocol.md § Errors).
    /// <see cref="Message"/> is the <c>detail</c> text for the user; a FastAPI validation error (422 without a code)
    /// gets a short summary instead.</summary>
    public class ApiException : Exception
    {
        public ApiException(int status, string? code, string message) : base(message)
        {
            Status = status;
            Code = code;
        }

        public int Status { get; }
        public string? Code { get; }
        /// <summary><c>stale_base</c>: the head (null: no model).</summary>
        public int? HeadRevision { get; init; }
        /// <summary><c>missing_blobs</c>: the hashes the project does not hold.</summary>
        public IReadOnlyList<string> Hashes { get; init; } = Array.Empty<string>();

        public bool IsStaleBase => Code == ErrorCodes.StaleBase;
        public bool IsMissingBlobs => Code == ErrorCodes.MissingBlobs;
        public bool IsNoSession => Code == ErrorCodes.NoSession;
        public bool IsSessionActive => Code == ErrorCodes.SessionActive;
        public bool IsNeedsSpace => Status == 507 || Code == ErrorCodes.NeedsSpace;
        public bool IsBusy => Status == 503;
        public bool IsUnauthorized => Status == 401;
    }

    /// <summary>The server could not be reached, or did not answer in time.</summary>
    public sealed class NetworkException : Exception
    {
        public NetworkException(string message, Exception inner) : base(message, inner) { }
    }

    public static class ErrorCodes
    {
        public const string InvalidCode = "invalid_code";
        public const string StaleBase = "stale_base";
        public const string MissingBlobs = "missing_blobs";
        public const string SessionActive = "session_active";
        public const string NoSession = "no_session";
        public const string NeedsSpace = "needs_space";
        public const string BatchTooLarge = "batch_too_large";
        public const string ModelTooLarge = "model_too_large";
        public const string InvalidModel = "invalid_model";
    }
}
