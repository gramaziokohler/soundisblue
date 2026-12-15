using System.Runtime.InteropServices;
using Rhino;
using Rhino.Commands;
using SoundIsBlue.Sync.Sync;
using static SoundIsBlue.Plugin.Commands.CommandSupport;

namespace SoundIsBlue.Plugin.Commands
{
    /// <summary>Says whether this Rhino is connected, which project the document is linked to and how sync goes.</summary>
    [Guid("af641798-3770-4b99-9e93-2e11c9cb097f")]
    public sealed class SoundIsBlueStatusCommand : Command
    {
        public override string EnglishName => "SoundIsBlueStatus";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            var connection = SoundIsBluePlugin.Instance.Tokens.Load();
            Say(connection == null ? "not connected (SoundIsBlueConnect)." : $"connected to {connection.Server}.");
            var link = DocumentLink.Read(doc);
            Say(link == null ? "this document is not linked (SoundIsBlueLink)." : $"this document is linked to \"{link.ProjectName}\".");
            var live = SoundIsBluePlugin.Instance.Live;
            if (live == null || live.DocumentSerial != doc.RuntimeSerialNumber)
            {
                Say("live sync is off for this document (SoundIsBlueSync).");
                return Result.Success;
            }
            var engine = live.Engine;
            string state = engine.Status switch
            {
                SyncStatus.Live => engine.IsBusy ? "sending" : "on",
                SyncStatus.Retrying => "waiting for the server, retrying",
                SyncStatus.Paused => "paused",
                _ => "off",
            };
            Say($"live sync {state}; {engine.PushCount} updates sent, app revision {engine.State.HeadRevision?.ToString() ?? "none yet"}, {engine.State.Pushed.Count} objects.");
            if (engine.LastReconcile != null) Say($"last full send: {engine.LastReconcile.Describe()}.");
            if (engine.Status == SyncStatus.Paused && engine.PauseReason != null) RhinoApp.WriteLine(engine.PauseReason);
            return Result.Success;
        }
    }
}
