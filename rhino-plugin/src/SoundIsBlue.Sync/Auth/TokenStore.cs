using System;
using System.Text;

namespace SoundIsBlue.Sync.Auth
{
    /// <summary>Encrypts a secret for this Windows user (DPAPI in the plugin; a fake in the tests).</summary>
    public interface ISecretProtector
    {
        byte[] Protect(byte[] plain);
        byte[] Unprotect(byte[] protectedBytes);
    }

    /// <summary>Plain string settings: Rhino's PersistentSettings in the plugin, a dictionary in the tests.</summary>
    public interface ISettingsBag
    {
        string? Get(string key);
        void Set(string key, string? value);
    }

    public sealed record Connection(string Server, string Token);

    public interface ITokenStore
    {
        Connection? Load();
        void Save(Connection connection);
        void Clear();
    }

    /// <summary>The server address in clear, the device token DPAPI-protected and base64-encoded.</summary>
    public sealed class TokenStore : ITokenStore
    {
        public const string ServerKey = "server";
        public const string TokenKey = "device_token";
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("soundisblue.rhino.device-token");

        private readonly ISettingsBag _settings;
        private readonly ISecretProtector _protector;

        public TokenStore(ISettingsBag settings, ISecretProtector protector)
        {
            _settings = settings;
            _protector = protector;
        }

        public Connection? Load()
        {
            string? server = _settings.Get(ServerKey);
            string? stored = _settings.Get(TokenKey);
            if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(stored)) return null;
            try
            {
                byte[] plain = _protector.Unprotect(Convert.FromBase64String(stored));
                return new Connection(server, Encoding.UTF8.GetString(plain));
            }
            catch (Exception)
            {
                return null;  // another Windows user's token, or a damaged setting: connect again
            }
        }

        public void Save(Connection connection)
        {
            _settings.Set(ServerKey, connection.Server);
            _settings.Set(TokenKey, Convert.ToBase64String(_protector.Protect(Encoding.UTF8.GetBytes(connection.Token))));
        }

        public void Clear()
        {
            _settings.Set(TokenKey, null);
        }

        internal static byte[] EntropyBytes => Entropy;
    }
}
