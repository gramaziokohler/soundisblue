using System.Collections.Generic;

namespace SoundIsBlue.Sync.Model
{
    /// <summary>Rhino unit systems and their length in metres: MODEL_RHINO_UNITS and MODEL_UNITS_TO_M in
    /// backend/config/constants.py, literal for literal so the scale is the same double.</summary>
    public static class Units
    {
        private static readonly Dictionary<string, string> RhinoUnits = new()
        {
            ["Microns"] = "um", ["Millimeters"] = "mm", ["Centimeters"] = "cm", ["Decimeters"] = "dm",
            ["Meters"] = "m", ["Kilometers"] = "km", ["Inches"] = "in", ["Feet"] = "ft", ["Yards"] = "yd",
            ["Miles"] = "mi",
        };

        private static readonly Dictionary<string, double> ToMetres = new()
        {
            ["um"] = 1e-6, ["mm"] = 1e-3, ["cm"] = 1e-2, ["dm"] = 1e-1, ["m"] = 1.0, ["km"] = 1e3,
            ["in"] = 0.0254, ["ft"] = 0.3048, ["yd"] = 0.9144, ["mi"] = 1609.344,
        };

        /// <summary>The unit code of a Rhino <c>UnitSystem</c> name, or null when the import refuses it.</summary>
        public static string? FromRhino(string unitSystemName) =>
            RhinoUnits.TryGetValue(unitSystemName, out var code) ? code : null;

        public static double ScaleToMetres(string code) => ToMetres[code];
    }
}
