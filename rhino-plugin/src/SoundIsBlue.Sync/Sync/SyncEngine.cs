using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Model;

namespace SoundIsBlue.Sync.Sync
{
    public enum SyncStatus { Stopped, Live, Retrying, Paused }

    /// <summary>Where the engine says what happens: the Rhino command line. May be called from any thread.</summary>
    public interface ISyncLog { void Message(string text); }

    public sealed class SyncOptions
    {
        public TimeSpan Debounce { get; init; } = TimeSpan.FromMilliseconds(500);
        public TimeSpan Heartbeat { get; init; } = PluginRoutes.Heartbeat;
        public TimeSpan FirstRetry { get; init; } = TimeSpan.FromSeconds(1);
        public TimeSpan MaxRetry { get; init; } = TimeSpan.FromSeconds(30);
        public int UploadBatchMaxBytes { get; init; } = PluginRoutes.UploadBatchMaxBytes;
    }

    /// <summary>
    /// The live sync of one document with one project (docs/reference/plugin-protocol.md § Sequences). Document
    /// events call <c>Mark*</c>; Rhino's Idle event calls <see cref="Tick"/> on the UI thread. A cycle reads the
    /// document there (<see cref="IDocumentSource"/>), then meshes, hashes, uploads and pushes on a worker thread;
    /// one cycle at a time, so pushes are strictly one after the other.
    /// </summary>
    public sealed class SyncEngine
    {
        private const string Prefix = "Sound is blue: ";

        private readonly IPluginApi _api;
        private readonly IDocumentSource _source;
        private readonly IClock _clock;
        private readonly ISyncLog _log;
        private readonly SyncOptions _options;
        private readonly DirtySet _dirty = new();
        private readonly Debouncer _debounce;
        private readonly Backoff _backoff;
        private readonly object _lock = new();
        private Task? _cycle;
        private Task? _heartbeat;
        private DateTime _retryAt = DateTime.MinValue;
        private DateTime _lastHeartbeat = DateTime.MinValue;
        private bool _needsFull;
        private bool _sessionOpen;
        private bool _saidOffline;
        private int _staleInRow;
        private int _busyInRow;
        private string _docName = "";

        public SyncEngine(IPluginApi api, IDocumentSource source, string projectId, ISyncLog log,
            IClock? clock = null, SyncOptions? options = null)
        {
            _api = api;
            _source = source;
            ProjectId = projectId;
            _log = log;
            _clock = clock ?? new SystemClock();
            _options = options ?? new SyncOptions();
            _debounce = new Debouncer(_options.Debounce);
            _backoff = new Backoff(_options.FirstRetry, _options.MaxRetry);
        }

        public string ProjectId { get; }
        /// <summary>New for each start of syncing: the server's version key (plugin-protocol.md § Live session).</summary>
        public string SessionId { get; private set; } = "";
        public SyncStatus Status { get; private set; } = SyncStatus.Stopped;
        public string? PauseReason { get; private set; }
        public SyncState State { get; } = new();
        public int PushCount { get; private set; }
        /// <summary>How the last full reconcile compared with the app's head (mesh parity with a file upload).</summary>
        public ReconcileReport? LastReconcile { get; private set; }
        public bool IsBusy { get { lock (_lock) return _cycle != null && !_cycle.IsCompleted; } }

        /// <summary>The server no longer knows the device token: the plugin forgets it.</summary>
        public event Action? Unauthorized;

        /// <summary>Begins with a full reconcile from the live document.</summary>
        public void Start(string docName)
        {
            _docName = docName;
            SessionId = Guid.NewGuid().ToString("N");
            State.Reset();
            _backoff.Reset();
            _needsFull = true;
            _sessionOpen = false;
            _saidOffline = false;
            _staleInRow = _busyInRow = 0;
            PauseReason = null;
            _retryAt = DateTime.MinValue;
            _lastHeartbeat = _clock.UtcNow;  // the first cycle opens the session
            Status = SyncStatus.Live;
            _dirty.All();
            _debounce.Fire();
        }

        /// <summary>Ends the live session on the server; returns that call (the tests await it).</summary>
        public Task Stop()
        {
            if (Status == SyncStatus.Stopped) return Task.CompletedTask;
            Status = SyncStatus.Stopped;
            _debounce.Clear();
            _dirty.Take();
            return EndSessionAsync();
        }

        public void MarkDirty(Guid objectId) => Touch(() => _dirty.Add(objectId));
        public void MarkLayersChanged() => Touch(_dirty.LayersChanged);
        public void MarkAll() => Touch(_dirty.All);

        private void Touch(Action mark)
        {
            if (Status == SyncStatus.Stopped) return;
            mark();
            _debounce.Touch(_clock.UtcNow);
        }

        /// <summary>UI thread. Starts a cycle when one is due and returns it (the tests await it), else null.</summary>
        public Task? Tick()
        {
            var now = _clock.UtcNow;
            if (Status is SyncStatus.Stopped or SyncStatus.Paused) return null;
            if (_sessionOpen && now - _lastHeartbeat >= _options.Heartbeat && (_heartbeat == null || _heartbeat.IsCompleted))
            {
                _lastHeartbeat = now;
                _heartbeat = Task.Run(HeartbeatAsync);
            }
            if (IsBusy || now < _retryAt) return null;
            if (!_debounce.IsDue(now) || _dirty.IsEmpty) return null;

            _debounce.Clear();
            var work = _dirty.Take();
            bool full = _needsFull || work.All;
            DocumentSnapshot snapshot;
            try
            {
                snapshot = _source.Collect(work.Ids, full);
            }
            catch (Exception e)
            {
                _dirty.Restore(work);
                Pause($"could not read the document ({e.Message}). Sync paused.");
                return null;
            }
            if (snapshot.Units == null)
            {
                _dirty.Restore(work);
                Pause("the document has no length unit the app knows. Set one in File > Properties > Units, then run SoundIsBlueSync.");
                return null;
            }
            var cycle = Task.Run(() => RunCycleAsync(snapshot, work, full));
            lock (_lock) _cycle = cycle;
            return cycle;
        }

        private async Task RunCycleAsync(DocumentSnapshot snapshot, DirtyWork work, bool full)
        {
            try
            {
                if (!_sessionOpen) await OpenSessionAsync().ConfigureAwait(false);
                var (items, warnings) = Build(snapshot);
                PlannedPush push;
                HashSet<string> serverHas;
                ReconcileReport? report = null;
                if (full)
                {
                    var head = await _api.GetHeadAsync(ProjectId).ConfigureAwait(false);
                    var headObjects = head.Objects ?? new Dictionary<string, string>();
                    push = RevisionDelta.Full(head.Revision, SessionId, items, snapshot.Layers, snapshot.Units, warnings);
                    serverHas = new HashSet<string>(headObjects.Values);
                    report = ReconcileReport.Compare(push.Request.Upserts, headObjects);
                }
                else
                {
                    push = RevisionDelta.Incremental(State, SessionId, items, snapshot.Layers, snapshot.Units);
                    serverHas = new HashSet<string>(State.Pushed.Values.Select(o => o.Mesh));
                    if (!push.Request.HasChanges)
                    {
                        Recovered();
                        return;
                    }
                }
                push = WithoutOversizeBlobs(push);
                await UploadMissingAsync(push, serverHas).ConfigureAwait(false);
                var result = await PushWithRepairsAsync(push).ConfigureAwait(false);
                RevisionDelta.Apply(State, push, result.Revision);
                _needsFull = false;
                _staleInRow = _busyInRow = 0;
                PushCount++;
                Recovered();
                if (report != null)
                {
                    LastReconcile = report;
                    Say($"sent the whole document (v{result.Version} in the app): {report.Describe()}.");
                }
                else
                {
                    Say($"sent {push.Request.Upserts.Count} changed, {push.Request.Deletes.Count} removed (v{result.Version} in the app).");
                }
            }
            catch (ApiException e)
            {
                _dirty.Restore(work);
                Refused(e);
            }
            catch (NetworkException e)
            {
                _dirty.Restore(work);
                if (full) _needsFull = true;
                ScheduleRetry(_backoff.Next());
                if (!_saidOffline)
                {
                    _saidOffline = true;
                    Say($"{e.Message}. Your changes are kept; retrying.");
                }
            }
            catch (Exception e)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause($"sync stopped by an error ({e.GetType().Name}: {e.Message}). Run SoundIsBlueSync to try again.");
            }
        }

        /// <summary>What a refusal means for the next cycle (plugin-protocol.md § 409 handling, § Errors).</summary>
        private void Refused(ApiException e)
        {
            if (e.IsStaleBase)
            {
                // Someone uploaded or restored in the browser: Rhino wins while connected.
                _staleInRow++;
                if (_staleInRow > PluginRoutes.StaleBaseRetries)
                {
                    Pause("the model keeps changing in the app. Sync paused; run SoundIsBlueSync to send the whole document again.");
                    return;
                }
                _needsFull = true;
                _dirty.All();
                _debounce.Fire();
                Say("the model changed in the app. Sending the whole document from Rhino.");
            }
            else if (e.IsBusy)
            {
                _busyInRow++;
                if (_busyInRow > PluginRoutes.BusyRetries) Pause($"{e.Message} Sync paused; run SoundIsBlueSync to try again.");
                else ScheduleRetry(PluginRoutes.BusyRetryDelay);
            }
            else if (e.IsSessionActive)
            {
                _needsFull = true;
                Pause($"{e.Message} Stop sync in that Rhino, then run SoundIsBlueSync again.");
            }
            else if (e.IsNeedsSpace)
            {
                _needsFull = true;
                Pause("Your model storage is full. Delete old versions or projects in the app, then sync again (SoundIsBlueSync).");
            }
            else if (e.IsUnauthorized)
            {
                Pause("this Rhino is no longer connected. Run SoundIsBlueConnect with a new code from the app.");
                Unauthorized?.Invoke();
            }
            else
            {
                // 413 model_too_large, 422 invalid_model, a validation error (a bug in the plugin): stop and say why.
                _needsFull = true;
                Pause($"the app refused the update ({e.Status} {e.Code ?? "error"}: {e.Message}). Sync paused.");
            }
        }

        /// <summary>The push, after uploading blobs the server lost (<c>missing_blobs</c>) or reopening an expired
        /// session (<c>no_session</c>); each repair is tried once.</summary>
        private async Task<RevisionResponse> PushWithRepairsAsync(PlannedPush push)
        {
            bool blobsRepaired = false, sessionRepaired = false;
            while (true)
            {
                try
                {
                    return await _api.PushRevisionAsync(ProjectId, push.Request).ConfigureAwait(false);
                }
                catch (ApiException e) when (e.IsMissingBlobs && !blobsRepaired && e.Hashes.All(push.Blobs.ContainsKey))
                {
                    blobsRepaired = true;
                    await UploadAsync(e.Hashes.Distinct().Select(h => new KeyValuePair<string, byte[]>(h, push.Blobs[h]))).ConfigureAwait(false);
                }
                catch (ApiException e) when (e.IsNoSession && !sessionRepaired)
                {
                    sessionRepaired = true;
                    await OpenSessionAsync().ConfigureAwait(false);
                }
            }
        }

        /// <summary>Meshing and hashing, off the UI thread.</summary>
        private static (List<BuiltItem>, List<SyncWarning>) Build(DocumentSnapshot snapshot)
        {
            double scale = Units.ScaleToMetres(snapshot.Units!);
            var items = new List<BuiltItem>(snapshot.Items.Count);
            var warnings = new List<SyncWarning>();
            foreach (var item in snapshot.Items)
            {
                var objects = new List<MeshedObject>(item.Parts.Count);
                foreach (var part in item.Parts)
                {
                    var meshed = ObjectBuilder.Build(part, scale, out var warning);
                    if (warning != null) warnings.Add(warning);
                    if (meshed != null) objects.Add(meshed);
                }
                items.Add(new BuiltItem(item.SourceId, objects));
            }
            return (items, warnings);
        }

        /// <summary>A blob above the batch limit cannot be sent: its object is left out, and the user told.</summary>
        private PlannedPush WithoutOversizeBlobs(PlannedPush push)
        {
            var tooLarge = push.Request.Upserts
                .Where(o => BlobBatches.FrameSize(push.Blobs[o.Mesh]) > _options.UploadBatchMaxBytes).ToList();
            if (tooLarge.Count == 0) return push;
            foreach (var o in tooLarge)
                Say($"object {(o.Name.Length > 0 ? $"\"{o.Name}\" " : "")}{o.Id} has {o.NTriangles:N0} triangles, too many to send; it is left out.");
            return RevisionDelta.Without(push, tooLarge.Select(o => o.Id).ToHashSet());
        }

        private async Task UploadMissingAsync(PlannedPush push, HashSet<string> serverHas)
        {
            var needed = push.Request.Upserts.Select(o => o.Mesh).Distinct().Where(h => !serverHas.Contains(h)).ToList();
            if (needed.Count == 0) return;
            var missing = new List<string>();
            for (int i = 0; i < needed.Count; i += PluginRoutes.MissingBatchMaxHashes)
            {
                var chunk = needed.GetRange(i, Math.Min(PluginRoutes.MissingBatchMaxHashes, needed.Count - i));
                missing.AddRange(await _api.MissingBlobsAsync(ProjectId, chunk).ConfigureAwait(false));
            }
            await UploadAsync(missing.Distinct().Where(push.Blobs.ContainsKey)
                .Select(h => new KeyValuePair<string, byte[]>(h, push.Blobs[h]))).ConfigureAwait(false);
        }

        private async Task UploadAsync(IEnumerable<KeyValuePair<string, byte[]>> blobs)
        {
            foreach (var batch in BlobBatches.Split(blobs, _options.UploadBatchMaxBytes))
                await _api.UploadBlobsAsync(ProjectId, BlobBatches.Encode(batch)).ConfigureAwait(false);
        }

        private async Task OpenSessionAsync()
        {
            _lastHeartbeat = _clock.UtcNow;
            await _api.StartSessionAsync(ProjectId, SessionId, _docName).ConfigureAwait(false);
            _sessionOpen = true;
        }

        /// <summary>Every 10 s while syncing, also when nothing changed.</summary>
        private async Task HeartbeatAsync()
        {
            try
            {
                await _api.StartSessionAsync(ProjectId, SessionId, _docName).ConfigureAwait(false);
            }
            catch (ApiException e) when (e.IsSessionActive || e.IsUnauthorized)
            {
                if (Status != SyncStatus.Stopped) Refused(e);
            }
            catch (Exception)
            {
                // A missed heartbeat shows in the next push (no_session reopens the session).
            }
        }

        private async Task EndSessionAsync()
        {
            if (!_sessionOpen) return;
            _sessionOpen = false;
            try { await _api.EndSessionAsync(ProjectId, SessionId).ConfigureAwait(false); }
            catch (Exception) { /* the session expires on the server 30 s after the last renewal */ }
        }

        private void ScheduleRetry(TimeSpan delay)
        {
            Status = SyncStatus.Retrying;
            _retryAt = _clock.UtcNow + delay;
            _debounce.Fire();
        }

        private void Recovered()
        {
            _backoff.Reset();
            _retryAt = DateTime.MinValue;
            if (Status == SyncStatus.Retrying) Status = SyncStatus.Live;
            if (_saidOffline)
            {
                _saidOffline = false;
                Say("connected again; your changes are sent.");
            }
        }

        private void Pause(string reason)
        {
            Status = SyncStatus.Paused;
            PauseReason = Prefix + reason;
            _log.Message(PauseReason);
        }

        private void Say(string text) => _log.Message(Prefix + text);
    }
}
