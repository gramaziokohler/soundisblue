using System.Runtime.InteropServices;
using Rhino;
using Rhino.Commands;
using static SoundIsBlue.Plugin.Commands.CommandSupport;

namespace SoundIsBlue.Plugin.Commands
{
    /// <summary>Stops live sync and forgets the device token on this computer.</summary>
    [Guid("932f094c-3408-4c74-807e-efa761ec7130")]
    public sealed class SoundIsBlueDisconnectCommand : Command
    {
        public override string EnglishName => "SoundIsBlueDisconnect";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            SoundIsBluePlugin.Instance.StopLive();
            SoundIsBluePlugin.Instance.Tokens.Clear();
            Say("disconnected; the token is removed from this computer. Revoke the device in the app to end it there too.");
            return Result.Success;
        }
    }
}
