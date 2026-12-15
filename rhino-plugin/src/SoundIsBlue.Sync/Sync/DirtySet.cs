using System;
using System.Collections.Generic;

namespace SoundIsBlue.Sync.Sync
{
    /// <summary>What changed since the last push. Thread-safe: document events add, the sync cycle takes.</summary>
    public sealed class DirtySet
    {
        private readonly object _lock = new();
        private HashSet<Guid> _ids = new();
        private bool _layers;
        private bool _all;

        public void Add(Guid id) { lock (_lock) _ids.Add(id); }
        public void LayersChanged() { lock (_lock) _layers = true; }
        public void All() { lock (_lock) _all = true; }

        public bool IsEmpty { get { lock (_lock) return _ids.Count == 0 && !_layers && !_all; } }

        public DirtyWork Take()
        {
            lock (_lock)
            {
                var work = new DirtyWork(_ids, _layers, _all);
                _ids = new HashSet<Guid>();
                _layers = _all = false;
                return work;
            }
        }

        /// <summary>Puts back work whose push failed, merged with what changed meanwhile.</summary>
        public void Restore(DirtyWork work)
        {
            lock (_lock)
            {
                _ids.UnionWith(work.Ids);
                _layers |= work.Layers;
                _all |= work.All;
            }
        }
    }

    public sealed record DirtyWork(IReadOnlyCollection<Guid> Ids, bool Layers, bool All)
    {
        public bool IsEmpty => Ids.Count == 0 && !Layers && !All;
    }

    /// <summary>Due a fixed time after the last change, so a burst of events gives one push.</summary>
    public sealed class Debouncer
    {
        private readonly TimeSpan _delay;
        private DateTime? _lastChange;

        public Debouncer(TimeSpan delay) { _delay = delay; }

        public void Touch(DateTime now) { _lastChange = now; }
        public void Fire() { _lastChange = DateTime.MinValue; }
        public void Clear() { _lastChange = null; }
        public bool IsDue(DateTime now) => _lastChange.HasValue && now - _lastChange.Value >= _delay;
    }

    /// <summary>1 s, 2 s, 4 s … up to the cap, after each failure in a row.</summary>
    public sealed class Backoff
    {
        private readonly TimeSpan _first;
        private readonly TimeSpan _max;
        public Backoff(TimeSpan first, TimeSpan max) { _first = first; _max = max; }
        public int Failures { get; private set; }
        public TimeSpan Next()
        {
            double seconds = _first.TotalSeconds * Math.Pow(2, Math.Min(Failures, 16));
            Failures++;
            return TimeSpan.FromSeconds(Math.Min(seconds, _max.TotalSeconds));
        }
        public void Reset() { Failures = 0; }
    }

    public interface IClock { DateTime UtcNow { get; } }

    public sealed class SystemClock : IClock { public DateTime UtcNow => DateTime.UtcNow; }
}
