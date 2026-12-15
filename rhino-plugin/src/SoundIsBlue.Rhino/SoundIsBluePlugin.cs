using System;
using System.Runtime.InteropServices;
using Rhino;
using Rhino.PlugIns;
using SoundIsBlue.Sync.Auth;

[assembly: Guid("b477eae9-648d-4e6e-b7c6-0ab2608db4ef")]
[assembly: PlugInDescription(DescriptionType.Organization, "Sound is blue")]
[assembly: PlugInDescription(DescriptionType.WebSite, "https://soundisblue.com")]

namespace SoundIsBlue.Plugin
{
    /// <summary>Keeps a Sound is blue project in step with the open Rhino document (rhino-plugin/README.md).</summary>
    public sealed class SoundIsBluePlugin : PlugIn
    {
        public SoundIsBluePlugin()
        {
            Instance = this;
        }

        public static SoundIsBluePlugin Instance { get; private set; } = null!;

        public override PlugInLoadTime LoadTime => PlugInLoadTime.AtStartup;

        /// <summary>Server address and device token; the token DPAPI-protected in the plugin's settings.</summary>
        public ITokenStore Tokens => new TokenStore(new RhinoSettingsBag(Settings), new DpapiProtector());

        /// <summary>The one live sync of this Rhino, or null.</summary>
        public LiveSync? Live { get; private set; }

        protected override LoadReturnCode OnLoad(ref string errorMessage)
        {
            RhinoDoc.EndOpenDocument += OnEndOpenDocument;
            RhinoDoc.CloseDocument += OnCloseDocument;
            return LoadReturnCode.Success;
        }

        protected override void OnShutdown()
        {
            StopLive();
            base.OnShutdown();
        }

        public void StartLive(RhinoDoc doc, DocumentLink link, SoundIsBlue.Sync.Auth.Connection connection)
        {
            StopLive();
            Live = new LiveSync(doc, link, connection);
            Live.Start();
        }

        public void StopLive()
        {
            Live?.Dispose();
            Live = null;
        }

        private void OnEndOpenDocument(object? sender, DocumentOpenEventArgs e)
        {
            if (e.Merge || e.Reference || e.Document == null) return;
            var link = DocumentLink.Read(e.Document);
            if (link != null)
                RhinoApp.WriteLine($"Sound is blue: this document is linked to project \"{link.ProjectName}\". Run SoundIsBlueSync to start live sync.");
        }

        private void OnCloseDocument(object? sender, DocumentEventArgs e)
        {
            if (Live != null && e.Document != null && Live.DocumentSerial == e.Document.RuntimeSerialNumber)
            {
                StopLive();
                RhinoApp.WriteLine("Sound is blue: live sync stopped (document closed).");
            }
        }
    }
}
