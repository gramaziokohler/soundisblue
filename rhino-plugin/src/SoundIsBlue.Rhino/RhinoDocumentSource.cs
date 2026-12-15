using System;
using System.Collections.Generic;
using System.Linq;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using SoundIsBlue.Sync.Mesh;
using SoundIsBlue.Sync.Model;
using SoundIsBlue.Sync.Sync;

namespace SoundIsBlue.Plugin
{
    /// <summary>
    /// Reads the live document with the .3dm import's rules (backend/services/model_import/rhino3dm_reader.py):
    /// objects in hidden mode or on a layout are left out; block instances are expanded with their transforms baked
    /// and member ids <c>uuid5(instance/…/member)</c>; a member keeps its own layer; an object is invisible when an
    /// instance around it sits on a hidden layer. UI thread only.
    /// </summary>
    internal sealed class RhinoDocumentSource : IDocumentSource
    {
        private const int MaxBlockDepth = 32;  // MODEL_MAX_BLOCK_DEPTH

        private static readonly ObjectEnumeratorSettings AllObjects = new()
        {
            NormalObjects = true, LockedObjects = true, HiddenObjects = true, ReferenceObjects = true,
            ActiveObjects = true, DeletedObjects = false, IdefObjects = false, VisibleFilter = false,
            IncludeLights = false, IncludeGrips = false, IncludePhantoms = false,
        };

        private readonly uint _docSerial;

        public RhinoDocumentSource(uint docSerial) { _docSerial = docSerial; }

        public DocumentSnapshot Collect(IReadOnlyCollection<Guid> ids, bool all)
        {
            var doc = RhinoDoc.FromRuntimeSerialNumber(_docSerial) ?? throw new InvalidOperationException("the document is closed");
            var reader = new Reader(doc);
            var objects = all
                ? doc.Objects.GetObjectList(AllObjects).Select(o => (o.Id, (RhinoObject?)o))
                : ids.Select(id => (id, (RhinoObject?)doc.Objects.FindId(id)));
            var items = objects.Select(o => new SourceItem(o.Item1, reader.Parts(o.Item2))).ToList();
            return new DocumentSnapshot
            {
                Layers = reader.Layers.Values.ToList(),
                Units = Units.FromRhino(doc.ModelUnitSystem.ToString()),
                DocumentName = doc.Name ?? "Untitled",
                Items = items,
            };
        }

        private sealed class Reader
        {
            private readonly RhinoDoc _doc;
            private readonly MeshingParameters _meshing;
            private readonly Dictionary<Guid, Func<IReadOnlyList<RawMesh>>?> _memberMeshes = new();

            public Reader(RhinoDoc doc)
            {
                _doc = doc;
                _meshing = doc.GetMeshingParameters(doc.MeshingParameterStyle);
                Layers = ReadLayers(doc);
            }

            /// <summary>By layer index.</summary>
            public Dictionary<int, SyncLayer> Layers { get; }

            public IReadOnlyList<SourcePart> Parts(RhinoObject? obj)
            {
                var parts = new List<SourcePart>();
                if (obj != null && !obj.IsDeleted && !obj.IsInstanceDefinitionGeometry)
                    Emit(obj, new List<Guid> { obj.Id }, null, new HashSet<Guid>(), true, parts);
                return parts;
            }

            private void Emit(RhinoObject obj, List<Guid> path, double[]? transform, HashSet<Guid> definitions, bool visible, List<SourcePart> parts)
            {
                var attributes = obj.Attributes;
                if (attributes.Mode == ObjectMode.Hidden || attributes.Space == ActiveSpace.PageSpace) return;
                if (obj is InstanceObject instance)
                {
                    EmitMembers(instance, path, transform, definitions, visible, parts);
                    return;
                }
                Func<IReadOnlyList<RawMesh>>? meshes;
                if (transform == null)
                {
                    meshes = RhinoMeshes.For(obj, _meshing);
                }
                else if (!_memberMeshes.TryGetValue(obj.Id, out meshes))
                {
                    // A block is often placed many times: mesh each member once per cycle.
                    var once = RhinoMeshes.For(obj, _meshing);
                    meshes = once == null ? null : new Lazy<IReadOnlyList<RawMesh>>(once).ToFunc();
                    _memberMeshes[obj.Id] = meshes;
                }
                if (meshes == null) return;
                parts.Add(new SourcePart
                {
                    Id = path.Count == 1 ? StableIds.Of(path[0]) : StableIds.BlockMember(path),
                    Name = attributes.Name ?? "",
                    LayerId = LayerOf(obj).Id,
                    SourceType = obj.Geometry.GetType().Name,
                    Visible = visible,
                    Transform = transform,
                    Meshes = meshes,
                });
            }

            private void EmitMembers(InstanceObject instance, List<Guid> path, double[]? transform, HashSet<Guid> definitions, bool visible, List<SourcePart> parts)
            {
                var definition = instance.InstanceDefinition;
                if (definition == null || definition.IsDeleted || definitions.Contains(definition.Id) || definitions.Count >= MaxBlockDepth) return;
                var placed = RhinoMeshes.Matrix(instance.InstanceXform);
                if (transform != null) placed = MeshRules.Compose(transform, placed);
                visible = visible && LayerOf(instance).Visible;
                var inner = new HashSet<Guid>(definitions) { definition.Id };
                foreach (var member in definition.GetObjects())
                {
                    if (member == null) continue;
                    Emit(member, new List<Guid>(path) { member.Id }, placed, inner, visible, parts);
                }
            }

            private SyncLayer LayerOf(RhinoObject obj) =>
                Layers.TryGetValue(obj.Attributes.LayerIndex, out var layer) ? layer : Layers.Values.First();

            private static Dictionary<int, SyncLayer> ReadLayers(RhinoDoc doc)
            {
                var live = doc.Layers.Where(l => !l.IsDeleted).ToList();
                var byId = live.ToDictionary(l => l.Id);
                bool Shown(Layer layer)
                {
                    var seen = new HashSet<Guid>();
                    Layer? current = layer;
                    while (current != null && current.IsVisible && seen.Add(current.Id))
                        current = byId.TryGetValue(current.ParentLayerId, out var parent) ? parent : null;
                    return current == null || current.IsVisible;
                }
                return live.ToDictionary(l => l.Index, l => new SyncLayer(
                    StableIds.Of(l.Id), l.Name, l.FullPath.Replace("::", "/"),
                    byId.ContainsKey(l.ParentLayerId) ? StableIds.Of(l.ParentLayerId) : null, Shown(l)));
            }
        }
    }

    internal static class LazyExtensions
    {
        public static Func<T> ToFunc<T>(this Lazy<T> lazy) => () => lazy.Value;
    }
}
