using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;
using Xunit;

namespace SoundIsBlue.Sync.Tests
{
    public class MeshRulesTests
    {
        [Fact]
        public void QuadSplitsAsTheImport()
        {
            var mesh = RawMesh.FromFaces(new double[12], new[] { (0, 1, 2, 3), (0, 1, 2, 2) });
            Assert.Equal(new[] { 0, 1, 2, 2, 3, 0, 0, 1, 2 }, mesh.Triangles);
        }

        [Fact]
        public void JoinOffsetsTheIndicesOfLaterMeshes()
        {
            var a = new RawMesh(new double[9], new[] { 0, 1, 2 });
            var joined = RawMesh.Join(new[] { a, a });
            Assert.Equal(new[] { 0, 1, 2, 3, 4, 5 }, joined.Triangles);
            Assert.Equal(6, joined.VertexCount);
        }

        [Fact]
        public void NonFiniteTrianglesAreDroppedWithAWarning()
        {
            var mesh = new RawMesh(new[] { 0, 0, 0, 1, 0, 0, 0, 1, 0, double.NaN, 0, 0 }, new[] { 0, 1, 2, 0, 1, 3 });
            var part = new SourcePart { Id = "a", Meshes = () => new[] { mesh } };
            var built = ObjectBuilder.Build(part, 1.0, out var warning);
            Assert.Equal(1, built!.Object.NTriangles);
            Assert.Equal(3, built.Object.NVertices);
            Assert.Equal("invalid_vertices", warning!.Code);
        }

        [Fact]
        public void AnObjectWithoutAreaGivesAWarningAndNoObject()
        {
            var mesh = new RawMesh(new double[] { 0, 0, 0, 1, 0, 0, 2, 0, 0 }, new[] { 0, 1, 2 });
            var built = ObjectBuilder.Build(new SourcePart { Id = "a", Meshes = () => new[] { mesh } }, 1.0, out var warning);
            Assert.Null(built);
            Assert.Equal("empty_mesh", warning!.Code);
        }

        [Fact]
        public void UnitsFollowTheBackendTable()
        {
            Assert.Equal("mm", Units.FromRhino("Millimeters"));
            Assert.Null(Units.FromRhino("None"));
            Assert.Equal(0.3048, Units.ScaleToMetres("ft"));
        }
    }
}
