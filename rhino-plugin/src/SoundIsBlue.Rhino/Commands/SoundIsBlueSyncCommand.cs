using System.Runtime.InteropServices;
using Rhino;
using Rhino.Commands;
using SoundIsBlue.Sync.Sync;
using static SoundIsBlue.Plugin.Commands.CommandSupport;

namespace SoundIsBlue.Plugin.Commands
{
    /// <summary>Starts live sync for this document (a full reconcile first), or stops it when it runs.</summary>
    [Guid("e5168b5d-4e9d-4fde-b7b8-9845f7ded671")]
    public sealed class SoundIsBlueSyncCommand : Command
    {
        public override string EnglishName => "SoundIsBlueSync";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            var plugin = SoundIsBluePlugin.Instance;
            var live = plugin.Live;
            if (live != null && live.DocumentSerial == doc.RuntimeSerialNumber && live.Engine.Status != SyncStatus.Paused)
            {
                plugin.StopLive();
                Say("live sync off. Edits stay in Rhino until you start it again.");
                return Result.Success;
            }
            var connection = RequireConnection();
            if (connection == null) return Result.Failure;
            var link = DocumentLink.Read(doc);
            if (link == null)
            {
                Say("this document has no project yet. Run SoundIsBlueLink first.");
                return Result.Failure;
            }
            if (live != null && live.DocumentSerial != doc.RuntimeSerialNumber)
                Say("live sync of the other document stopped: one document syncs at a time.");
            plugin.StartLive(doc, link, connection);
            return Result.Success;
        }
    }
}
