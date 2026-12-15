using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;

namespace SoundIsBlue.LiveCheck
{
    /// <summary>
    /// The plugin's sync against a real backend, with an in-memory document instead of Rhino:
    /// pair with a code from the app, create a project, full push (three boxes in millimetres, one a block member),
    /// a move, a rename, a layer switch-off, a delete, a second session whose full reconcile must find every mesh
    /// unchanged, and the end of the session. Exits 1 at the first step that does not give the expected head.
    /// Usage: SoundIsBlue.LiveCheck --api http://localhost:8130 --code K7MQ2XHD
    /// </summary>
    internal static class Program
    {
        private static async Task<int> Main(string[] args)
        {
            string api = Arg(args, "--api") ?? PluginRoutes.DefaultServer;
            string? code = Arg(args, "--code");
            if (code == null)
            {
                Console.Error.WriteLine("usage: SoundIsBlue.LiveCheck --api <backend> --code <pairing code from the app>");
                return 2;
            }
            try
            {
                await new Check(api).RunAsync(code);
                Console.WriteLine("live check: all steps passed");
                return 0;
            }
            catch (CheckFailed e)
            {
                Console.Error.WriteLine($"live check FAILED: {e.Message}");
                return 1;
            }
        }

        private static string? Arg(string[] args, string name)
        {
            int i = Array.IndexOf(args, name);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
    }

    internal sealed class CheckFailed : Exception { public CheckFailed(string m) : base(m) { } }

    internal sealed class Check
    {
        private readonly string _server;
        private readonly ConsoleLog _log = new();
        private readonly MemoryDocument _doc = new();

        public Check(string server) { _server = server; }

        public async Task RunAsync(string code)
        {
            using var anonymous = new PluginApi(_server, null);
            var pair = await anonymous.PairAsync(code, "LiveCheck (no Rhino)");
            Step($"paired as device {pair.DeviceId}");
            using var api = new PluginApi(_server, pair.Token);
            var project = await api.CreateProjectAsync($"LiveCheck {DateTime.Now:HH:mm:ss}");
            Step($"created project {project.Id}; open {PluginRoutes.OpenInApp(project.Id)}");
            Expect((await api.ListProjectsAsync()).Any(p => p.Id == project.Id), "the new project is listed");

            var engine = new SyncEngine(api, _doc, project.Id, _log);
            var wall = _doc.Box("Wall", 0, MemoryDocument.Walls);
            var floor = _doc.Box("Floor", 3000, MemoryDocument.Walls);
            var instance = _doc.BlockMember("Seat", 6000);
            engine.Start("livecheck.3dm");
            await Cycle(engine);
            var head = await api.GetHeadAsync(project.Id);
            Expect(head.Revision != null && head.Objects.Count == 3, $"full push gives 3 objects (got {head.Objects.Count})");
            Expect(head.Objects[StableIds.Of(wall)] == engine.State.Pushed[StableIds.Of(wall)].Mesh, "the head names the wall's hash");
            Expect(head.Objects.ContainsKey(_doc.MemberId(instance)), "the block member has its uuid5 id");
            Step($"full push: version {head.Revision}, {head.Objects.Count} objects");

            string before = head.Objects[StableIds.Of(wall)];
            _doc.Box("Wall", 500, MemoryDocument.Walls, wall);
            engine.MarkDirty(wall);
            await Cycle(engine);
            head = await api.GetHeadAsync(project.Id);
            Expect(head.Objects[StableIds.Of(wall)] != before, "the moved wall has a new hash");
            Step($"move: version {head.Revision}");

            _doc.Box("North wall", 500, MemoryDocument.Walls, wall);
            engine.MarkDirty(wall);
            await Cycle(engine);
            head = await api.GetHeadAsync(project.Id);
            Step($"rename: version {head.Revision}");

            _doc.WallsVisible = false;
            engine.MarkLayersChanged();
            await Cycle(engine);
            Step($"layer switched off: version {(await api.GetHeadAsync(project.Id)).Revision}");

            _doc.Remove(floor);
            engine.MarkDirty(floor);
            await Cycle(engine);
            head = await api.GetHeadAsync(project.Id);
            Expect(head.Objects.Count == 2 && !head.Objects.ContainsKey(StableIds.Of(floor)), "the deleted floor is gone");
            Step($"delete: version {head.Revision}");
            await engine.Stop();
            Step("session ended");

            var second = new SyncEngine(api, _doc, project.Id, _log);
            second.Start("livecheck.3dm");
            await Cycle(second);
            var report = second.LastReconcile!;
            Expect(report.SameMesh == 2 && report.OtherMesh == 0 && report.New == 0 && report.Removed == 0,
                $"a new session finds every mesh unchanged ({report.Describe()})");
            Step($"second session reconcile: {report.Describe()}");
            await second.Stop();
        }

        private async Task Cycle(SyncEngine engine)
        {
            await Task.Delay(600);  // past the debounce
            var cycle = engine.Tick() ?? throw new CheckFailed("no cycle was due");
            await cycle;
            if (engine.Status != SyncStatus.Live) throw new CheckFailed($"sync is {engine.Status}: {engine.PauseReason}");
        }

        private static void Expect(bool ok, string what)
        {
            if (!ok) throw new CheckFailed(what);
        }

        private static void Step(string text) => Console.WriteLine("  ok  " + text);
    }

    internal sealed class ConsoleLog : ISyncLog
    {
        public void Message(string text) => Console.WriteLine("      " + text);
    }

    /// <summary>A document in millimetres with one layer, top-level boxes and one block instance.</summary>
    internal sealed class MemoryDocument : IDocumentSource
    {
        public static readonly Guid Walls = Guid.Parse("6a1d3f00-0000-4000-8000-0000000000c1");
        private readonly Dictionary<Guid, Func<bool, List<SourcePart>>> _objects = new();
        private readonly Dictionary<Guid, Guid> _members = new();
        public bool WallsVisible = true;

        public Guid Box(string name, double x, Guid layer, Guid? id = null)
        {
            var guid = id ?? Guid.NewGuid();
            var mesh = Cube(x, 0, 2500);
            _objects[guid] = _ => new List<SourcePart>
            {
                new() { Id = StableIds.Of(guid), Name = name, LayerId = StableIds.Of(layer), SourceType = "Brep", Meshes = () => new[] { mesh } },
            };
            return guid;
        }

        public Guid BlockMember(string name, double x)
        {
            var instance = Guid.NewGuid();
            var member = Guid.NewGuid();
            _members[instance] = member;
            var mesh = Cube(0, 0, 450);
            var transform = MeshRules.Identity();
            transform[3] = x;
            _objects[instance] = visible => new List<SourcePart>
            {
                new()
                {
                    Id = StableIds.BlockMember(new[] { instance, member }), Name = name, LayerId = StableIds.Of(Walls),
                    SourceType = "Mesh", Transform = transform, Visible = visible, Meshes = () => new[] { mesh },
                },
            };
            return instance;
        }

        public string MemberId(Guid instance) => StableIds.BlockMember(new[] { instance, _members[instance] });
        public void Remove(Guid id) => _objects.Remove(id);

        public DocumentSnapshot Collect(IReadOnlyCollection<Guid> ids, bool all) => new()
        {
            Units = "mm",
            DocumentName = "livecheck.3dm",
            Layers = new[] { new SyncLayer(StableIds.Of(Walls), "Walls", "Walls", null, WallsVisible) },
            Items = (all ? _objects.Keys.ToList() : ids.ToList())
                .Select(id => new SourceItem(id, _objects.TryGetValue(id, out var parts) ? parts(WallsVisible) : new List<SourcePart>()))
                .ToList(),
        };

        private static RawMesh Cube(double x, double y, double size)
        {
            var p = new List<double>();
            for (int dz = 0; dz < 2; dz++)
                for (int dy = 0; dy < 2; dy++)
                    for (int dx = 0; dx < 2; dx++)
                        p.AddRange(new[] { x + dx * size, y + dy * size, dz * size });
            var quads = new[] { (0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5) };
            return RawMesh.FromFaces(p.ToArray(), quads);
        }
    }
}
