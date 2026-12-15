using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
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
        public TimeSpan Heartbeat { get; init; } = TimeSpan.FromSeconds(10);
        public TimeSpan FirstRetry { get; init; } = TimeSpan.FromSeconds(1);
        public TimeSpan MaxRetry { get; init; } = TimeSpan.FromSeconds(30);
        public int UploadBatchMaxBytes { get; init; } = PluginRoutes.UploadBatchMaxBytes;
    }

    /// <summary>
    /// The live sync of one document with one project. Document events call <c>Mark*</c>; Rhino's Idle event calls
    /// <see cref="Tick"/> on the UI thread. A cycle reads the document there (<see cref="IDocumentSource"/>), then
    /// meshes, hashes, uploads and pushes on a worker thread; only one cycle runs at a time.
    /// </summary>
    public sealed class SyncEngine
    {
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
        private bool _saidOffline;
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
        public SyncStatus Status { get; private set; } = SyncStatus.Stopped;
        public string? PauseReason { get; private set; }
        public SyncState State { get; } = new();
        public int PushCount { get; private set; }
        /// <summary>How the last full reconcile compared with the app's head (mesh parity with a file upload).</summary>
        public ReconcileReport? LastReconcile { get; private set; }
        public bool IsBusy { get { lock (_lock) return _cycle != null && !_cycle.IsCompleted; } }

        /// <summary>Begins with a full reconcile from the live document.</summary>
        public void Start(string docName)
        {
            _docName = docName;
            State.Reset();
            _backoff.Reset();
            _needsFull = true;
            _saidOffline = false;
            PauseReason = null;
            _retryAt = DateTime.MinValue;
            _lastHeartbeat = _clock.UtcNow;  // the first cycle opens the session
            Status = SyncStatus.Live;
            _dirty.All();
            _debounce.Fire();
        }

        public void Stop()
        {
            if (Status == SyncStatus.Stopped) return;
            Status = SyncStatus.Stopped;
            _debounce.Clear();
            _dirty.Take();
            _ = EndSessionAsync();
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

        /// <summary>UI thread. Starts a cycle when one is due; returns it (the tests await it), else null.</summary>
        public Task? Tick()
        {
            var now = _clock.UtcNow;
            if (Status is SyncStatus.Stopped or SyncStatus.Paused || IsBusy) return null;
            if (now - _lastHeartbeat >= _options.Heartbeat && (_heartbeat == null || _heartbeat.IsCompleted) && !_needsFull)
            {
                _lastHeartbeat = now;
                _heartbeat = Task.Run(HeartbeatAsync);
            }
            if (now < _retryAt) return null;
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
                Pause($"Sound is blue: could not read the document ({e.Message}). Sync paused.");
                return null;
            }
            if (snapshot.Units == null)
            {
                _dirty.Restore(work);
                Pause("Sound is blue: the document has no length unit the app knows. Set one in File > Properties > Units, then run SoundIsBlueSync.");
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
                if (full) await StartSessionAsync().ConfigureAwait(false);
                var (items, warnings) = Build(snapshot);
                PlannedPush push;
                HashSet<string> serverHas;
                ReconcileReport? report = null;
                if (full)
                {
                    var head = await _api.GetHeadAsync(ProjectId).ConfigureAwait(false);
                    push = RevisionDelta.Full(head.Revision, items, snapshot.Layers, snapshot.Units, snapshot.DocumentName, warnings);
                    serverHas = new HashSet<string>(head.Objects?.Values ?? Enumerable.Empty<string>());
                    report = ReconcileReport.Compare(push.Request.Upserts, head.Objects ?? new Dictionary<string, string>());
                }
                else
                {
                    push = RevisionDelta.Incremental(State, items, snapshot.Layers, snapshot.Units, snapshot.DocumentName, warnings);
                    serverHas = new HashSet<string>(State.Pushed.Values.Select(o => o.Mesh));
                    if (!push.Request.HasChanges && !work.Layers)
                    {
                        Recovered();
                        return;
                    }
                }
                await UploadMissingAsync(push, serverHas).ConfigureAwait(false);
                var result = await _api.PushRevisionAsync(ProjectId, push.Request).ConfigureAwait(false);
                RevisionDelta.Apply(State, push, result.Revision);
                _needsFull = false;
                PushCount++;
                Recovered();
                if (report != null) LastReconcile = report;
                _log.Message(report != null
                    ? $"Sound is blue: sent the whole document (version {result.Revision}): {report.Describe()}."
                    : $"Sound is blue: sent {push.Request.Upserts.Count} changed, {push.Request.Deletes.Count} removed (version {result.Revision}).");
            }
            catch (ApiException e) when (e.IsStaleBase)
            {
                _dirty.Restore(work);
                _dirty.All();
                bool again = _needsFull;
                _needsFull = true;
                if (again) ScheduleRetry();  // a full push was refused too: do not loop at full speed
                else _debounce.Fire();
                _log.Message("Sound is blue: the model changed in the app. Sending the whole document from Rhino.");
            }
            catch (ApiException e) when (e.IsSessionActive)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause("Sound is blue: another Rhino is live on this project. Stop sync there, then run SoundIsBlueSync again.");
            }
            catch (ApiException e) when (e.IsNeedsSpace)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause("Sound is blue: your storage is full. Free space in the app (it shows the storage dialog), then run SoundIsBlueSync.");
            }
            catch (ApiException e) when (e.IsUnauthorized)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause("Sound is blue: the app no longer accepts this Rhino. Run SoundIsBlueConnect with a new code.");
            }
            catch (ApiException e)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause($"Sound is blue: the app refused the update ({e.Status}: {e.Message}). Sync paused; run SoundIsBlueSync to try again.");
            }
            catch (NetworkException e)
            {
                _dirty.Restore(work);
                if (full) _needsFull = true;
                ScheduleRetry();
                if (!_saidOffline)
                {
                    _saidOffline = true;
                    _log.Message($"Sound is blue: {e.Message}. Your changes are kept; retrying.");
                }
            }
            catch (Exception e)
            {
                _dirty.Restore(work);
                _needsFull = true;
                Pause($"Sound is blue: sync stopped by an error ({e.GetType().Name}: {e.Message}). Run SoundIsBlueSync to try again.");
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

        private async Task UploadMissingAsync(PlannedPush push, HashSet<string> serverHas)
        {
            var candidates = push.Blobs.Keys.Where(h => !serverHas.Contains(h)).ToList();
            if (candidates.Count == 0) return;
            var missing = new List<string>();
            for (int i = 0; i < candidates.Count; i += PluginRoutes.MissingBatchMaxHashes)
            {
                var chunk = candidates.Skip(i).Take(PluginRoutes.MissingBatchMaxHashes).ToList();
                missing.AddRange(await _api.MissingBlobsAsync(ProjectId, chunk).ConfigureAwait(false));
            }
            var blobs = missing.Distinct().Where(push.Blobs.ContainsKey).Select(h => new KeyValuePair<string, byte[]>(h, push.Blobs[h]));
            foreach (var batch in BlobBatches.Split(blobs, _options.UploadBatchMaxBytes))
                await _api.UploadBlobsAsync(ProjectId, BlobBatches.Encode(batch)).ConfigureAwait(false);
        }

        private Task StartSessionAsync()
        {
            _lastHeartbeat = _clock.UtcNow;
            return _api.SessionAsync(ProjectId, true, _docName);
        }

        private async Task HeartbeatAsync()
        {
            try
            {
                await _api.SessionAsync(ProjectId, true, _docName).ConfigureAwait(false);
            }
            catch (ApiException e) when (e.IsSessionActive)
            {
                Pause("Sound is blue: another Rhino is live on this project. Stop sync there, then run SoundIsBlueSync again.");
            }
            catch (Exception)
            {
                // A missed heartbeat is reported by the next push.
            }
        }

        private async Task EndSessionAsync()
        {
            try { await _api.SessionAsync(ProjectId, false, _docName).ConfigureAwait(false); }
            catch (Exception) { /* the session expires on the server without heartbeats */ }
        }

        private void ScheduleRetry()
        {
            Status = SyncStatus.Retrying;
            _retryAt = _clock.UtcNow + _backoff.Next();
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
                _log.Message("Sound is blue: connected again; your changes are sent.");
            }
        }

        private void Pause(string reason)
        {
            Status = SyncStatus.Paused;
            PauseReason = reason;
            _log.Message(reason);
        }
    }
}
