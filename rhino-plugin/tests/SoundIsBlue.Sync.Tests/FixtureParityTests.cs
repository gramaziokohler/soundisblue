using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;
using Xunit;

namespace SoundIsBlue.Sync.Tests
{
    /// <summary>The core library gives the bytes, hashes and ids of the backend's import (tests/make_fixtures.py).</summary>
    public class FixtureParityTests
    {
        private static readonly JsonElement Fixtures = JsonDocument.Parse(
            File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "meshes.json"))).RootElement;

        public static IEnumerable<object[]> MeshCases() =>
            Fixtures.GetProperty("meshes").EnumerateArray().Select(c => new object[] { c.GetProperty("name").GetString()! });

        [Theory]
        [MemberData(nameof(MeshCases))]
        public void BlobHashAndBoxEqualTheBackendWriter(string name)
        {
            var c = Fixtures.GetProperty("meshes").EnumerateArray().Single(e => e.GetProperty("name").GetString() == name);
            var meshes = c.GetProperty("meshes").EnumerateArray().Select(m => new RawMesh(
                m.GetProperty("positions").EnumerateArray().SelectMany(p => p.EnumerateArray().Select(v => v.GetDouble())).ToArray(),
                m.GetProperty("triangles").EnumerateArray().SelectMany(t => t.EnumerateArray().Select(v => v.GetInt32())).ToArray()))
                .ToList();
            double[]? transform = null;
            foreach (var m in c.GetProperty("transforms").EnumerateArray())
            {
                var matrix = m.EnumerateArray().Select(v => v.GetDouble()).ToArray();
                transform = transform == null ? matrix : MeshRules.Compose(transform, matrix);
            }
            var part = new SourcePart { Id = "x", Transform = transform, Meshes = () => meshes, SourceType = "Brep" };

            var built = ObjectBuilder.Build(part, Units.ScaleToMetres(c.GetProperty("units").GetString()!), out _);

            Assert.NotNull(built);
            Assert.Equal(Convert.FromBase64String(c.GetProperty("expected_blob").GetString()!), built!.Blob);
            Assert.Equal(c.GetProperty("expected_hash").GetString(), built.Object.Mesh);
            Assert.Equal(c.GetProperty("expected_bbox").EnumerateArray().Select(v => v.GetDouble()).ToArray(), built.Object.Bbox);
        }

        [Fact]
        public void BlockMemberIdsEqualTheBackend()
        {
            foreach (var c in Fixtures.GetProperty("block_ids").EnumerateArray())
            {
                var path = c.GetProperty("path").EnumerateArray().Select(v => Guid.Parse(v.GetString()!));
                Assert.Equal(c.GetProperty("expected").GetString(), StableIds.BlockMember(path));
            }
        }

        [Fact]
        public void BlockMemberIdMatchesTheFormatDocumentExample()
        {
            var id = StableIds.BlockMember(new[]
            {
                Guid.Parse("11111111-1111-1111-1111-111111111111"), Guid.Parse("22222222-2222-2222-2222-222222222222"),
            });
            Assert.Equal("b1a7e4e4-cd51-5c70-a865-5d2bef453646", id);
        }
    }
}
