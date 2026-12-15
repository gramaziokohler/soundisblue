using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace SoundIsBlue.Sync.Auth
{
    /// <summary>DPAPI for the current Windows user (CryptProtectData), called directly so the plugin needs no
    /// System.Security.Cryptography.ProtectedData package next to it in Rhino.</summary>
    public sealed class DpapiProtector : ISecretProtector
    {
        private const int UiForbidden = 0x1;
        private readonly byte[] _entropy;

        public DpapiProtector() : this(TokenStore.EntropyBytes) { }
        public DpapiProtector(byte[] entropy) { _entropy = entropy; }

        public byte[] Protect(byte[] plain) => Run(plain, protect: true);
        public byte[] Unprotect(byte[] protectedBytes) => Run(protectedBytes, protect: false);

        private byte[] Run(byte[] input, bool protect)
        {
            var dataIn = Blob.From(input);
            var entropy = Blob.From(_entropy);
            var dataOut = new Blob();
            try
            {
                bool ok = protect
                    ? CryptProtectData(ref dataIn, null, ref entropy, IntPtr.Zero, IntPtr.Zero, UiForbidden, ref dataOut)
                    : CryptUnprotectData(ref dataIn, IntPtr.Zero, ref entropy, IntPtr.Zero, IntPtr.Zero, UiForbidden, ref dataOut);
                if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
                var result = new byte[dataOut.Size];
                Marshal.Copy(dataOut.Data, result, 0, dataOut.Size);
                return result;
            }
            finally
            {
                dataIn.Free();
                entropy.Free();
                if (dataOut.Data != IntPtr.Zero) LocalFree(dataOut.Data);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Blob
        {
            public int Size;
            public IntPtr Data;

            public static Blob From(byte[] bytes)
            {
                var blob = new Blob { Size = bytes.Length, Data = Marshal.AllocHGlobal(Math.Max(bytes.Length, 1)) };
                Marshal.Copy(bytes, 0, blob.Data, bytes.Length);
                return blob;
            }

            public void Free()
            {
                if (Data != IntPtr.Zero) Marshal.FreeHGlobal(Data);
                Data = IntPtr.Zero;
            }
        }

        [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CryptProtectData(ref Blob dataIn, string? description, ref Blob entropy,
            IntPtr reserved, IntPtr prompt, int flags, ref Blob dataOut);

        [DllImport("crypt32.dll", SetLastError = true)]
        private static extern bool CryptUnprotectData(ref Blob dataIn, IntPtr description, ref Blob entropy,
            IntPtr reserved, IntPtr prompt, int flags, ref Blob dataOut);

        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr handle);
    }
}
