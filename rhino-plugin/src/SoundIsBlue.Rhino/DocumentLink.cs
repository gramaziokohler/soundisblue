using Rhino;

namespace SoundIsBlue.Plugin
{
    /// <summary>The project a document is linked to, kept in the document's user text so that a reopened file
    /// continues the same project.</summary>
    public sealed record DocumentLink(string ProjectId, string ProjectName)
    {
        private const string Section = "SoundIsBlue";
        private const string ProjectIdEntry = "project_id";
        private const string ProjectNameEntry = "project_name";

        public static DocumentLink? Read(RhinoDoc doc)
        {
            string? id = doc.Strings.GetValue(Section, ProjectIdEntry);
            if (string.IsNullOrEmpty(id)) return null;
            return new DocumentLink(id, doc.Strings.GetValue(Section, ProjectNameEntry) ?? id);
        }

        public void Write(RhinoDoc doc)
        {
            doc.Strings.SetString(Section, ProjectIdEntry, ProjectId);
            doc.Strings.SetString(Section, ProjectNameEntry, ProjectName);
        }
    }
}
