using System;
using System.Collections.Generic;
using System.Linq;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;
using Xunit;

namespace SoundIsBlue.Sync.Tests
{
    public class DeltaTests
    {
        private static readonly List<SyncLayer> Layers = new() { new SyncLayer("l1", "Walls", "Walls", null, true) };

        private static BuiltItem Item(Guid id, params SourcePart[] parts) =>
            new(id, parts.Select(p => ObjectBuilder.Build(p, 1.0, out _)!).ToList());

        private static SourcePart Part(Guid id, double x, string name = "wall", string layer = "l1", bool visible = true, string? partId = null) =>
            new() { Id = partId ?? StableIds.Of(id), Name = name, LayerId = layer, SourceType = "Brep", Visible = visible, Meshes = () => new[] { FakeDocument.Box(x) } };

        private static SyncState Pushed(params BuiltItem[] items)
        {
            var state = new SyncState();
            var full = RevisionDelta.Full(null, "s", items, Layers, "m", new List<SyncWarning>());
            RevisionDelta.Apply(state, full, 1);
            return state;
        }

        private static PlannedPush Delta(SyncState state, params BuiltItem[] items) =>
            RevisionDelta.Incremental(state, "s", items, Layers, "m");

        [Fact]
        public void AddedObjectIsAnUpsertWithItsBlob()
        {
            var a = Guid.NewGuid();
            var push = Delta(new SyncState(), Item(a, Part(a, 0)));
            Assert.Single(push.Request.Upserts);
            Assert.Empty(push.Request.Deletes);
            Assert.True(push.Blobs.ContainsKey(push.Request.Upserts[0].Mesh));
        }

        [Fact]
        public void UnchangedObjectIsNotSentAgain()
        {
            var a = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            Assert.False(Delta(state, Item(a, Part(a, 0))).Request.HasChanges);
        }

        [Fact]
        public void MovedObjectIsAnUpsertWithANewHash()
        {
            var a = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            var push = Delta(state, Item(a, Part(a, 5)));
            Assert.NotEqual(state.Pushed[StableIds.Of(a)].Mesh, push.Request.Upserts.Single().Mesh);
        }

        [Fact]
        public void DeletedObjectIsADelete()
        {
            var a = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            var push = Delta(state, new BuiltItem(a, new List<MeshedObject>()));
            Assert.Equal(new[] { StableIds.Of(a) }, push.Request.Deletes);
            Assert.Empty(push.Request.Upserts);
        }

        [Theory]
        [InlineData("renamed", "l1", true)]
        [InlineData("wall", "l2", true)]
        [InlineData("wall", "l1", false)]
        public void RenameLayerMoveAndVisibilityKeepTheMesh(string name, string layer, bool visible)
        {
            var a = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            var push = Delta(state, Item(a, Part(a, 0, name, layer, visible)));
            var upsert = push.Request.Upserts.Single();
            Assert.Equal(state.Pushed[StableIds.Of(a)].Mesh, upsert.Mesh);
            Assert.Equal((name, layer, visible), (upsert.Name, upsert.Layer, upsert.Visible));
        }

        [Fact]
        public void BlockInstanceThatLosesAMemberDeletesItsId()
        {
            var inst = Guid.NewGuid();
            var m1 = StableIds.BlockMember(new[] { inst, Guid.NewGuid() });
            var m2 = StableIds.BlockMember(new[] { inst, Guid.NewGuid() });
            var state = Pushed(Item(inst, Part(inst, 0, partId: m1), Part(inst, 2, partId: m2)));
            var push = Delta(state, Item(inst, Part(inst, 0, partId: m1)));
            Assert.Equal(new[] { m2 }, push.Request.Deletes);
            Assert.Empty(push.Request.Upserts);
        }

        [Fact]
        public void LayersAreSentOnlyWhenTheTableChanged()
        {
            var a = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            Assert.Null(Delta(state, Item(a, Part(a, 3))).Request.Layers);
            var renamed = new List<SyncLayer> { new("l1", "Walls 2", "Walls 2", null, true) };
            var push = RevisionDelta.Incremental(state, "s", new[] { Item(a, Part(a, 0)) }, renamed, "m");
            Assert.Equal(renamed, push.Request.Layers);
            Assert.True(push.Request.HasChanges);
        }

        [Fact]
        public void TheFirstDeltaOfAnEmptyProjectHasBaseZero()
        {
            var a = Guid.NewGuid();
            Assert.Equal(0, Delta(new SyncState(), Item(a, Part(a, 0))).Request.BaseRevision);
        }

        [Fact]
        public void FullPushListsEveryObjectAndApplyReplacesTheState()
        {
            var a = Guid.NewGuid();
            var b = Guid.NewGuid();
            var state = Pushed(Item(a, Part(a, 0)));
            var full = RevisionDelta.Full(7, "s", new[] { Item(b, Part(b, 1)) }, Layers, "m", new List<SyncWarning>());
            Assert.True(full.Request.Full);
            Assert.Equal(7, full.Request.BaseRevision);
            RevisionDelta.Apply(state, full, 8);
            Assert.Equal(new[] { StableIds.Of(b) }, state.Pushed.Keys);
            Assert.Equal(8, state.HeadRevision);
        }
    }
}
