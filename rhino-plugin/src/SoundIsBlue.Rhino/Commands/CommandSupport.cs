using System;
using System.Threading.Tasks;
using Rhino;
using Rhino.Input.Custom;
using SoundIsBlue.Sync.Api;
using SoundIsBlue.Sync.Auth;

namespace SoundIsBlue.Plugin.Commands
{
    internal static class CommandSupport
    {
        public const string Prefix = "Sound is blue: ";

        public static void Say(string text) => RhinoApp.WriteLine(Prefix + text);

        /// <summary>Runs a short HTTP call from a command. The client never resumes on the UI thread, so waiting
        /// here cannot deadlock; the request timeout bounds the wait.</summary>
        public static T Call<T>(Func<Task<T>> call) => Task.Run(call).GetAwaiter().GetResult();

        /// <summary>The message for a failed call, or rethrows what is not a call failure.</summary>
        public static string Describe(Exception e) => e switch
        {
            NetworkException n => n.Message + ". Is the app running?",
            ApiException { IsUnauthorized: true } => "the app no longer accepts this Rhino. Run SoundIsBlueConnect with a new code.",
            ApiException a => $"the app refused ({a.Status}: {a.Message}).",
            _ => throw e,
        };

        public static Connection? RequireConnection()
        {
            var connection = SoundIsBluePlugin.Instance.Tokens.Load();
            if (connection == null) Say("not connected. Run SoundIsBlueConnect with the code the app shows under Connect Rhino.");
            return connection;
        }

        /// <summary>A string from the command line; null when the user pressed Escape.</summary>
        public static string? Ask(string prompt, string? defaultValue)
        {
            var get = new GetString();
            get.SetCommandPrompt(prompt);
            if (!string.IsNullOrEmpty(defaultValue)) get.SetDefaultString(defaultValue);
            get.AcceptNothing(true);
            var result = get.Get();
            if (get.CommandResult() != Rhino.Commands.Result.Success) return null;
            string value = result == Rhino.Input.GetResult.String ? get.StringResult() : "";
            value = value.Trim();
            return value.Length > 0 ? value : defaultValue;
        }
    }
}
