using System;
using System.Runtime.InteropServices;
using Rhino;
using Rhino.Commands;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Auth;
using static SoundIsBlue.Plugin.Commands.CommandSupport;

namespace SoundIsBlue.Plugin.Commands
{
    /// <summary>Pairs this Rhino with the user's space in the app, with the code from "Connect Rhino".</summary>
    [Guid("3909a9af-bf4d-4b48-bfd0-1570de54a7e1")]
    public sealed class SoundIsBlueConnectCommand : Command
    {
        public override string EnglishName => "SoundIsBlueConnect";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            var saved = SoundIsBluePlugin.Instance.Tokens.Load();
            string? server = Ask("Sound is blue server address", saved?.Server ?? PluginRoutes.DefaultServer);
            if (server == null) return Result.Cancel;
            if (!Uri.TryCreate(server, UriKind.Absolute, out var uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
            {
                Say($"\"{server}\" is not a server address, e.g. {PluginRoutes.DefaultServer}.");
                return Result.Failure;
            }
            string? code = Ask("Pairing code shown in the app (Connect Rhino)", null);
            if (string.IsNullOrEmpty(code)) return Result.Cancel;

            try
            {
                using var api = new PluginApi(server, null);
                var pair = Call(() => api.PairAsync(code.Replace(" ", "").ToUpperInvariant(), $"Rhino on {Environment.MachineName}"));
                SoundIsBluePlugin.Instance.StopLive();
                SoundIsBluePlugin.Instance.Tokens.Save(new Connection(server.TrimEnd('/'), pair.Token));
                Say($"connected to {server}. Next: SoundIsBlueLink to choose the project for this document.");
                return Result.Success;
            }
            catch (Exception e) when (e is ApiException or NetworkException)
            {
                Say(e is ApiException { Status: 400 or 404 or 410 } a
                    ? $"the code was not accepted ({a.Message}). Codes are single-use and last 10 minutes: make a new one in the app."
                    : Describe(e));
                return Result.Failure;
            }
        }
    }
}
