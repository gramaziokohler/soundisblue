using System;

namespace SoundIsBlue.Sync.Api
{
    /// <summary>The server answered with an error status. <see cref="Code"/> is the protocol's error code when the
    /// body names one (<c>session_active</c>, <c>needs_space</c>, <c>stale_base</c>…).</summary>
    public class ApiException : Exception
    {
        public ApiException(int status, string? code, string message, int? headRevision = null) : base(message)
        {
            Status = status;
            Code = code;
            HeadRevision = headRevision;
        }

        public int Status { get; }
        public string? Code { get; }
        /// <summary>The head a 409 names, when it names one.</summary>
        public int? HeadRevision { get; }

        public bool IsStaleBase => Status == 409 && Code != ErrorCodes.SessionActive;
        public bool IsSessionActive => Status == 409 && Code == ErrorCodes.SessionActive;
        public bool IsNeedsSpace => Status == 507 || Code == ErrorCodes.NeedsSpace;
        public bool IsUnauthorized => Status == 401 || Status == 403;
    }

    /// <summary>The server could not be reached, or did not answer in time.</summary>
    public sealed class NetworkException : Exception
    {
        public NetworkException(string message, Exception inner) : base(message, inner) { }
    }

    public static class ErrorCodes
    {
        public const string SessionActive = "session_active";
        public const string NeedsSpace = "needs_space";
    }
}
