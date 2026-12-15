using Rhino;
using SoundIsBlue.Sync.Auth;

namespace SoundIsBlue.Plugin
{
    /// <summary>The plugin's PersistentSettings as the core library's settings bag.</summary>
    internal sealed class RhinoSettingsBag : ISettingsBag
    {
        private readonly PersistentSettings _settings;
        public RhinoSettingsBag(PersistentSettings settings) { _settings = settings; }

        public string? Get(string key) => _settings.TryGetString(key, out string value) ? value : null;

        public void Set(string key, string? value)
        {
            if (value == null) _settings.DeleteItem(key);
            else _settings.SetString(key, value);
        }
    }
}
