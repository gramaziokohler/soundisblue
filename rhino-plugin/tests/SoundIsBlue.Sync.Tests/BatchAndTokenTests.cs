using System;
using System.Collections.Generic;
using System.Linq;
using SoundIsBlue.Sync.Auth;
using SoundIsBlue.Sync.Sync;
using Xunit;

namespace SoundIsBlue.Sync.Tests
{
    public class BatchAndTokenTests
    {
        private static KeyValuePair<string, byte[]> Blob(int i, int size) => new($"{i:x32}", new byte[size]);

        [Fact]
        public void BatchesStayUnderTheLimitAndKeepTheOrder()
        {
            var blobs = Enumerable.Range(0, 10).Select(i => Blob(i, 80)).ToList();  // 100 bytes per frame
            var batches = BlobBatches.Split(blobs, 350);
            Assert.Equal(new[] { 3, 3, 3, 1 }, batches.Select(b => b.Count));
            Assert.All(batches, b => Assert.True(b.Sum(x => BlobBatches.FrameSize(x.Value)) <= 350));
            Assert.Equal(blobs.Select(b => b.Key), batches.SelectMany(b => b).Select(b => b.Key));
        }

        [Fact]
        public void ABlobOverTheLimitGoesAlone()
        {
            var batches = BlobBatches.Split(new[] { Blob(1, 10), Blob(2, 1000), Blob(3, 10) }, 100);
            Assert.Equal(new[] { 1, 1, 1 }, batches.Select(b => b.Count));
        }

        [Fact]
        public void FramingRoundTrips()
        {
            var batch = new List<KeyValuePair<string, byte[]>> { new("00112233445566778899aabbccddeeff", new byte[] { 1, 2, 3 }) };
            var bytes = BlobBatches.Encode(batch);
            Assert.Equal(16 + 4 + 3, bytes.Length);
            Assert.Equal(new byte[] { 3, 0, 0, 0 }, bytes[16..20]);
            var back = BlobBatches.Decode(bytes).Single();
            Assert.Equal(batch[0].Key, back.Key);
            Assert.Equal(batch[0].Value, back.Value);
        }

        [Fact]
        public void TokenRoundTripsAndIsNotStoredInClear()
        {
            var settings = new MemorySettings();
            var store = new TokenStore(settings, new XorProtector());
            store.Save(new Connection("http://localhost:8000", "secret-token"));
            Assert.DoesNotContain("secret-token", settings.Values.Values);
            Assert.Equal(new Connection("http://localhost:8000", "secret-token"), store.Load());
            store.Clear();
            Assert.Null(store.Load());
        }

        [Fact]
        public void DpapiRoundTripsForThisUser()
        {
            if (!OperatingSystem.IsWindows()) return;
            var settings = new MemorySettings();
            var store = new TokenStore(settings, new DpapiProtector());
            store.Save(new Connection("http://localhost:8000", "dpapi-token"));
            Assert.Equal("dpapi-token", store.Load()!.Token);
            var otherEntropy = new TokenStore(settings, new DpapiProtector(new byte[] { 1, 2, 3 }));
            Assert.Null(otherEntropy.Load());
        }

        [Fact]
        public void DebouncerIsDueOnlyAfterTheQuietTime()
        {
            var t0 = new DateTime(2026, 1, 1);
            var d = new Debouncer(TimeSpan.FromMilliseconds(500));
            Assert.False(d.IsDue(t0));
            d.Touch(t0);
            Assert.False(d.IsDue(t0.AddMilliseconds(499)));
            d.Touch(t0.AddMilliseconds(400));
            Assert.False(d.IsDue(t0.AddMilliseconds(899)));
            Assert.True(d.IsDue(t0.AddMilliseconds(900)));
        }
    }
}
