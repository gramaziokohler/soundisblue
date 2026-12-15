using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using Rhino;
using Rhino.Commands;
using Rhino.Input;
using SoundIsBlue.Sync.Api;
using static SoundIsBlue.Plugin.Commands.CommandSupport;

namespace SoundIsBlue.Plugin.Commands
{
    /// <summary>Chooses the project this document keeps in step, or creates one. Stored in the document.</summary>
    [Guid("c7b2b032-26a5-4c8e-908a-8a44e0dbe575")]
    public sealed class SoundIsBlueLinkCommand : Command
    {
        public override string EnglishName => "SoundIsBlueLink";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            var connection = RequireConnection();
            if (connection == null) return Result.Failure;
            try
            {
                using var api = new PluginApi(connection.Server, connection.Token);
                var projects = Call(() => api.ListProjectsAsync()).ToList();
                var current = DocumentLink.Read(doc);
                RhinoApp.WriteLine("  0  New project for this document");
                for (int i = 0; i < projects.Count; i++)
                {
                    string mark = projects[i].Id == current?.ProjectId ? "  (linked now)" : "";
                    RhinoApp.WriteLine($"  {i + 1}  {projects[i].Name}{mark}");
                }
                int choice = Math.Max(0, projects.FindIndex(p => p.Id == current?.ProjectId) + 1);
                if (RhinoGet.GetInteger("Project number", true, ref choice, 0, projects.Count) != Result.Success) return Result.Cancel;

                ProjectInfo project;
                if (choice == 0)
                {
                    string fallback = string.IsNullOrEmpty(doc.Name) ? "Rhino model" : Path.GetFileNameWithoutExtension(doc.Name);
                    string? name = Ask("Name of the new project", fallback);
                    if (name == null) return Result.Cancel;
                    project = Call(() => api.CreateProjectAsync(name));
                }
                else
                {
                    project = projects[choice - 1];
                }

                var live = SoundIsBluePlugin.Instance.Live;
                if (live != null && live.DocumentSerial == doc.RuntimeSerialNumber && live.Link.ProjectId != project.Id)
                {
                    SoundIsBluePlugin.Instance.StopLive();
                    Say("live sync stopped: the document now goes to another project.");
                }
                new DocumentLink(project.Id, project.Name).Write(doc);
                Say($"this document is linked to \"{project.Name}\" (saved with the file). Next: SoundIsBlueSync.");
                Say($"open the project in the browser: {PluginRoutes.OpenInApp(project.Id)}");
                return Result.Success;
            }
            catch (Exception e) when (e is ApiException or NetworkException)
            {
                Say(Describe(e));
                return Result.Failure;
            }
        }
    }
}
