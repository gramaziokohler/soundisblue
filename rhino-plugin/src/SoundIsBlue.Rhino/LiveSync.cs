using System;
using System.Threading;
using Rhino;
using Rhino.Commands;
using Rhino.DocObjects;
using Rhino.DocObjects.Tables;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Auth;
using SoundIsBlue.Sync.Sync;

namespace SoundIsBlue.Plugin
{
    /// <summary>Wires one document's events to a <see cref="SyncEngine"/> and ticks it when Rhino is idle.</summary>
    public sealed class LiveSync : IDisposable
    {
        /// <summary>Rhino's Idle event comes when Rhino becomes idle; the timer makes sure a due push still goes when
        /// nothing else happens. It only posts to the UI thread.</summary>
        private static readonly TimeSpan TimerPeriod = TimeSpan.FromMilliseconds(200);

        private readonly PluginApi _api;
        private readonly Timer _timer;
        private int _tickPosted;

        internal LiveSync(RhinoDoc doc, DocumentLink link, Connection connection)
        {
            DocumentSerial = doc.RuntimeSerialNumber;
            Link = link;
            _api = new PluginApi(connection.Server, connection.Token);
            Engine = new SyncEngine(_api, new RhinoDocumentSource(DocumentSerial), link.ProjectId, new CommandLineLog());
            // plugin-protocol.md § 3: a refused token is forgotten; the user connects again.
            Engine.Unauthorized += () => RhinoApp.InvokeOnUiThread(new Action(() => SoundIsBluePlugin.Instance.Tokens.Clear()));
            _timer = new Timer(_ => PostTick(), null, Timeout.Infinite, Timeout.Infinite);
        }

        public uint DocumentSerial { get; }
        public DocumentLink Link { get; }
        public SyncEngine Engine { get; }

        public void Start()
        {
            RhinoDoc.AddRhinoObject += OnObject;
            RhinoDoc.DeleteRhinoObject += OnObject;
            RhinoDoc.UndeleteRhinoObject += OnObject;
            RhinoDoc.ReplaceRhinoObject += OnReplace;
            RhinoDoc.ModifyObjectAttributes += OnAttributes;
            RhinoDoc.LayerTableEvent += OnLayers;
            RhinoDoc.InstanceDefinitionTableEvent += OnBlocks;
            RhinoDoc.DocumentPropertiesChanged += OnProperties;
            RhinoApp.Idle += OnIdle;
            var doc = RhinoDoc.FromRuntimeSerialNumber(DocumentSerial);
            Engine.Start(doc?.Name ?? "Untitled");
            _timer.Change(TimerPeriod, TimerPeriod);
            RhinoApp.WriteLine($"Sound is blue: live sync on for project \"{Link.ProjectName}\". Sending the document…");
        }

        public void Dispose()
        {
            RhinoDoc.AddRhinoObject -= OnObject;
            RhinoDoc.DeleteRhinoObject -= OnObject;
            RhinoDoc.UndeleteRhinoObject -= OnObject;
            RhinoDoc.ReplaceRhinoObject -= OnReplace;
            RhinoDoc.ModifyObjectAttributes -= OnAttributes;
            RhinoDoc.LayerTableEvent -= OnLayers;
            RhinoDoc.InstanceDefinitionTableEvent -= OnBlocks;
            RhinoDoc.DocumentPropertiesChanged -= OnProperties;
            RhinoApp.Idle -= OnIdle;
            _timer.Dispose();
            _ = Engine.Stop();  // ends the live session on the server; it expires there anyway after 30 s
        }

        private bool Mine(RhinoDoc? doc) => doc != null && doc.RuntimeSerialNumber == DocumentSerial;

        private void OnObject(object? sender, RhinoObjectEventArgs e)
        {
            if (!Mine(e.TheObject?.Document)) return;
            // Geometry inside a block definition changes every instance of it.
            if (e.TheObject!.IsInstanceDefinitionGeometry) Engine.MarkAll();
            else Engine.MarkDirty(e.ObjectId);
        }

        private void OnReplace(object? sender, RhinoReplaceObjectEventArgs e)
        {
            if (Mine(e.Document)) Engine.MarkDirty(e.ObjectId);
        }

        private void OnAttributes(object? sender, RhinoModifyObjectAttributesEventArgs e)
        {
            if (Mine(e.Document)) Engine.MarkDirty(e.RhinoObject.Id);
        }

        private void OnLayers(object? sender, LayerTableEventArgs e)
        {
            if (!Mine(e.Document)) return;
            // Objects keep their layer id, so only the layer table changes for them; block members also take their
            // visibility from the layers of the instances around them, so every instance is read again.
            Engine.MarkLayersChanged();
            foreach (var instance in e.Document.Objects.GetObjectList(ObjectType.InstanceReference))
                Engine.MarkDirty(instance.Id);
        }

        private void OnBlocks(object? sender, InstanceDefinitionTableEventArgs e)
        {
            if (Mine(e.Document)) Engine.MarkAll();
        }

        private void OnProperties(object? sender, DocumentEventArgs e)
        {
            if (Mine(e.Document)) Engine.MarkAll();  // units may have changed: every coordinate changes
        }

        private void OnIdle(object? sender, EventArgs e) => Tick();

        private void PostTick()
        {
            if (Interlocked.Exchange(ref _tickPosted, 1) == 1) return;
            RhinoApp.InvokeOnUiThread(new Action(() =>
            {
                Interlocked.Exchange(ref _tickPosted, 0);
                Tick();
            }));
        }

        private void Tick()
        {
            if (Command.InCommand()) return;  // objects change when a command ends; read them then
            Engine.Tick();
        }

        private sealed class CommandLineLog : ISyncLog
        {
            public void Message(string text) => RhinoApp.InvokeOnUiThread(new Action(() => RhinoApp.WriteLine(text)));
        }
    }
}
