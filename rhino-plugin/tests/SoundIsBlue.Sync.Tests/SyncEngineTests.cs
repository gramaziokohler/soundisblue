using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;
using Xunit;

namespace SoundIsBlue.Sync.Tests
{
    /// <summary>The engine over real HTTP calls to the fake protocol server.</summary>
    public class SyncEngineTests
    {
        private readonly FakePluginServer _server = new();
        private readonly FakeDocument _doc = new();
        private readonly FakeClock _clock = new();
        private readonly ListLog _log = new();
        private readonly SyncEngine _engine;

        public SyncEngineTests()
        {
            _server.Projects["p1"] = "Hall";
            var api = new PluginApi("http://localhost:8000", FakePluginServer.Token, _server);
            _engine = new SyncEngine(api, _doc, "p1", _log, _clock);
        }

        private async Task<bool> TickAfter(double ms)
        {
            _clock.Advance(ms);
            var cycle = _engine.Tick();
            if (cycle == null) return false;
            await cycle;
            return true;
        }

        private async Task StartedWith(int objects)
        {
            for (int i = 0; i < objects; i++) _doc.Add(i * 2);
            _engine.Start("hall.3dm");
            Assert.True(await TickAfter(0));
        }

        [Fact]
        public async Task StartPushesTheWholeDocument()
        {
            await StartedWith(3);
            var push = _server.Pushes.Single();
            Assert.True(push["full"]!.GetValue<bool>());
            Assert.Equal(3, _server.Head.Count);
            Assert.Equal(1, _server.Revision);
            Assert.True(_doc.LastCollectAll);
            Assert.Equal(_doc.Objects.Keys.Select(StableIds.Of).OrderBy(x => x), _server.Head.Keys.OrderBy(x => x));
        }

        [Fact]
        public async Task AChangeIsSentOnce500MsAfterTheLastEvent()
        {
            await StartedWith(2);
            var wall = _doc.Objects.Keys.First();
            for (int i = 0; i < 10; i++)  // a burst, as a drag that ends or a gumball move gives
            {
                _doc.Set(wall, 100 + i);
                _engine.MarkDirty(wall);
                Assert.False(await TickAfter(100));
            }
            Assert.False(await TickAfter(399));
            Assert.True(await TickAfter(1));
            Assert.Equal(2, _server.Pushes.Count);
            var push = _server.Pushes[1];
            Assert.False(push["full"]!.GetValue<bool>());
            Assert.Equal(1, push["base_revision"]!.GetValue<int>());
            Assert.Single(push["upserts"]!.AsArray());
            Assert.Equal(2, _server.UploadCount);  // one upload for the start, one for the moved wall
            Assert.False(await TickAfter(1000));  // nothing left to send
        }

        [Fact]
        public async Task ADeleteIsSent()
        {
            await StartedWith(2);
            var wall = _doc.Objects.Keys.First();
            _doc.Objects.Remove(wall);
            _engine.MarkDirty(wall);
            Assert.True(await TickAfter(500));
            Assert.Equal(StableIds.Of(wall), _server.Pushes[1]["deletes"]!.AsArray().Single()!.GetValue<string>());
            Assert.Single(_server.Head);
        }

        [Fact]
        public async Task AStaleBaseLeadsToAFullReconcileAndRhinoWins()
        {
            await StartedWith(2);
            _server.ExternalCommit();  // a browser upload replaced the head
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 50);
            _engine.MarkDirty(wall);
            Assert.True(await TickAfter(500));  // refused with 409
            Assert.Single(_server.Pushes);
            Assert.True(await TickAfter(0));  // the reconcile goes at once
            var push = _server.Pushes[1];
            Assert.True(push["full"]!.GetValue<bool>());
            Assert.Equal(2, push["base_revision"]!.GetValue<int>());
            Assert.Empty(push["deletes"]!.AsArray());
            Assert.Equal(2, _server.Head.Count);
            Assert.Equal(3, _engine.State.HeadRevision);
            Assert.Contains(_log.Lines, l => l.Contains("changed in the app"));
            Assert.Equal(new ReconcileReport(2, 0, 0, 2, 0), _engine.LastReconcile);
        }

        [Fact]
        public async Task TheReconcileCountsMeshesTheAppAlreadyHas()
        {
            await StartedWith(3);
            var moved = _doc.Objects.Keys.First();
            _doc.Set(moved, 77);
            _doc.Add(40);
            await _engine.Stop();
            _engine.Start("hall.3dm");  // a new session: full reconcile against the head
            Assert.True(await TickAfter(0));
            Assert.Equal(new ReconcileReport(4, 2, 1, 1, 0), _engine.LastReconcile);
            Assert.Contains(_log.Lines, l => l.Contains("2 unchanged in the app, 1 with a different mesh, 1 new"));
        }

        [Fact]
        public async Task NetworkFailureKeepsTheChangesRetriesWithBackoffAndSaysSoOnce()
        {
            await StartedWith(1);
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 9);
            _engine.MarkDirty(wall);
            _server.NetworkFailures = 2;
            Assert.True(await TickAfter(500));   // fails
            Assert.Equal(SyncStatus.Retrying, _engine.Status);
            Assert.False(await TickAfter(500));  // backoff: 1 s
            Assert.True(await TickAfter(500));   // fails again
            Assert.False(await TickAfter(1500)); // backoff: 2 s
            Assert.True(await TickAfter(500));   // goes through
            Assert.Equal(SyncStatus.Live, _engine.Status);
            Assert.Equal(2, _server.Pushes.Count);
            Assert.Single(_log.Lines, l => l.Contains("not reachable"));
            Assert.Single(_log.Lines, l => l.Contains("connected again"));
        }

        [Fact]
        public async Task NeedsSpacePausesAndSaysWhatToDo()
        {
            await StartedWith(1);
            _server.NextPushError = (507, "needs_space");
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 3);
            _engine.MarkDirty(wall);
            Assert.True(await TickAfter(500));
            Assert.Equal(SyncStatus.Paused, _engine.Status);
            Assert.Contains("storage is full", _engine.PauseReason);
            _engine.MarkDirty(wall);
            Assert.False(await TickAfter(5000));  // paused: nothing is sent
        }

        [Fact]
        public async Task AnotherLiveRhinoPausesTheSync()
        {
            _server.SessionActive = true;
            _doc.Add(0);
            _engine.Start("hall.3dm");
            Assert.True(await TickAfter(0));
            Assert.Equal(SyncStatus.Paused, _engine.Status);
            Assert.Contains("OTHER-PC", _engine.PauseReason);
            Assert.Empty(_server.Pushes);
        }

        [Fact]
        public async Task ARevokedTokenPausesAndAsksToConnectAgain()
        {
            var api = new PluginApi("http://localhost:8000", "revoked", _server);
            var engine = new SyncEngine(api, _doc, "p1", _log, _clock);
            bool forgot = false;
            engine.Unauthorized += () => forgot = true;
            _doc.Add(0);
            engine.Start("hall.3dm");
            await engine.Tick()!;
            Assert.Equal(SyncStatus.Paused, engine.Status);
            Assert.Contains("SoundIsBlueConnect", engine.PauseReason);
            Assert.True(forgot);
        }

        [Fact]
        public async Task ADocumentWithoutAKnownUnitIsNotSent()
        {
            _doc.Units = null;
            _doc.Add(0);
            _engine.Start("hall.3dm");
            Assert.Null(_engine.Tick());
            Assert.Equal(SyncStatus.Paused, _engine.Status);
            Assert.Contains("Units", _engine.PauseReason);
            await Task.CompletedTask;
        }

        [Fact]
        public async Task OnlyMissingBlobsAreUploaded()
        {
            _doc.Add(0);
            _doc.Add(0);  // two walls with the same mesh: one blob
            _engine.Start("hall.3dm");
            Assert.True(await TickAfter(0));
            Assert.Single(_server.Blobs);
            Assert.Equal(1, _server.UploadCount);
        }

        [Fact]
        public async Task PairListAndCreateProjects()
        {
            var anonymous = new PluginApi("http://localhost:8000", null, _server);
            var pair = await anonymous.PairAsync(FakePluginServer.PairCode, "Rhino on DEV-PC");
            Assert.Equal(FakePluginServer.Token, pair.Token);
            var wrong = await Assert.ThrowsAsync<ApiException>(() => anonymous.PairAsync("WRONG123", "x"));
            Assert.Equal("invalid_code", wrong.Code);

            var api = new PluginApi("http://localhost:8000", pair.Token, _server);
            var created = await api.CreateProjectAsync("Atrium");
            var projects = await api.ListProjectsAsync();
            Assert.Contains(projects, p => p.Id == created.Id && p.Name == "Atrium");
        }
    
        [Fact]
        public async Task FirstPushOpensASessionAndSendsBaseZero()
        {
            await StartedWith(1);
            var push = _server.Pushes.Single();
            Assert.Equal(0, push["base_revision"]!.GetValue<int>());
            Assert.Equal(_engine.SessionId, push["session_id"]!.GetValue<string>());
            Assert.Equal(_engine.SessionId, _server.LiveSession);
            Assert.Matches("^[0-9a-f]{32}$", _engine.SessionId);
            Assert.False(push.ContainsKey("doc_name"));
            Assert.False(push["upserts"]![0]!.AsObject().ContainsKey("bbox"));
        }

        [Fact]
        public async Task StopEndsTheSession()
        {
            await StartedWith(1);
            await _engine.Stop();
            Assert.Equal(new[] { _engine.SessionId }, _server.EndedSessions);
            Assert.Null(_server.LiveSession);
        }

        [Fact]
        public async Task TheSessionIsRenewedEvery10SecondsAlsoWithoutChanges()
        {
            await StartedWith(1);
            int before = _server.Requests.Count(r => r.EndsWith("/session"));
            _clock.Advance(10_000);
            Assert.Null(_engine.Tick());
            await Task.Delay(200);
            Assert.Equal(before + 1, _server.Requests.Count(r => r.EndsWith("/session")));
        }

        [Fact]
        public async Task AnExpiredSessionIsReopenedAndThePushResent()
        {
            await StartedWith(1);
            _server.LiveSession = null;  // expired on the server
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 4);
            _engine.MarkDirty(wall);
            Assert.True(await TickAfter(500));
            Assert.Equal(2, _server.Pushes.Count);
            Assert.Equal(_engine.SessionId, _server.LiveSession);
            Assert.Equal(SyncStatus.Live, _engine.Status);
        }

        [Fact]
        public async Task MissingBlobsAreUploadedAgainAndThePushResent()
        {
            await StartedWith(1);
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 8);
            _engine.MarkDirty(wall);
            var hash = FakeDocumentHash(8);
            _server.LoseBlobs = new List<string> { hash };  // swept after an hour, say
            Assert.True(await TickAfter(500));
            Assert.Equal(2, _server.Pushes.Count);
            Assert.True(_server.Blobs.ContainsKey(hash));
        }

        [Fact]
        public async Task BusyIsRetriedAfterTwoSecondsThenPaused()
        {
            await StartedWith(1);
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 6);
            _engine.MarkDirty(wall);
            _server.BusyAnswers = 1;
            Assert.True(await TickAfter(500));
            Assert.Equal(SyncStatus.Retrying, _engine.Status);
            Assert.False(await TickAfter(1999));
            Assert.True(await TickAfter(1));
            Assert.Equal(2, _server.Pushes.Count);

            _engine.MarkDirty(wall);
            _doc.Set(wall, 7);
            _server.BusyAnswers = 100;
            for (int i = 0; i < 6; i++) Assert.True(await TickAfter(2000));
            Assert.Equal(SyncStatus.Paused, _engine.Status);
        }

        [Fact]
        public async Task StaleBaseFourTimesInARowPauses()
        {
            await StartedWith(1);
            var wall = _doc.Objects.Keys.First();
            _doc.Set(wall, 10);
            _engine.MarkDirty(wall);
            for (int i = 0; i < 4; i++)
            {
                _server.NextPushError = (409, "stale_base");  // the head keeps moving under every push
                Assert.True(await TickAfter(500));
                Assert.Equal(i < 3 ? SyncStatus.Live : SyncStatus.Paused, _engine.Status);
            }
            Assert.Single(_server.Pushes);
            Assert.Contains("keeps changing", _engine.PauseReason);
        }

        [Fact]
        public async Task ABlobAboveTheBatchLimitIsLeftOutAndTheRestSent()
        {
            var big = Guid.NewGuid();
            var positions = new List<double>();
            var triangles = new List<int>();
            for (int i = 0; i < 200; i++)
            {
                positions.AddRange(new double[] { i, 0, 0, i + 1, 0, 0, i, 1, 0 });
                triangles.AddRange(new[] { 3 * i, 3 * i + 1, 3 * i + 2 });
            }
            var mesh = new RawMesh(positions.ToArray(), triangles.ToArray());
            _doc.Objects[big] = new List<SourcePart> { new() { Id = StableIds.Of(big), LayerId = "l1", SourceType = "Mesh", Meshes = () => new[] { mesh } } };
            _doc.Add(0);
            var api = new PluginApi("http://localhost:8000", FakePluginServer.Token, _server);
            var engine = new SyncEngine(api, _doc, "p1", _log, _clock, new SyncOptions { UploadBatchMaxBytes = 10_000 });
            engine.Start("hall.3dm");
            await engine.Tick()!;
            Assert.Single(_server.Head);
            Assert.DoesNotContain(StableIds.Of(big), _server.Head.Keys);
            Assert.Contains(_log.Lines, l => l.Contains("too many to send"));
        }

        private static string FakeDocumentHash(double x) =>
            ObjectBuilder.Build(new SourcePart { Id = "h", Meshes = () => new[] { FakeDocument.Box(x) } }, 1.0, out _)!.Object.Mesh;
    }
}
