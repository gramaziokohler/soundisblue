/**
 * Live source levels — pure, so a level / mute / solo change only recomputes numbers and never
 * re-runs a simulation. A grid listener's heatmap (lib/acoustics/grid-heatmap.ts) holds each
 * source at 0 dB re 1 m; these levels raise it to what the sound cards play. A sound's level is
 * already dB(A) at 1 m (`level_dba`), so it is used as is.
 */

const dbToEnergy = (db: number) => 10 ** (db / 10);
const energyToDb = (e: number) => 10 * Math.log10(e);

/**
 * Level of every simulated source: the energy sum of its audible sounds (several sounds at one
 * position are one simulated source). A source with no audible sound is null.
 */
export function sourceLevelsOf(
  sourceSounds: Readonly<Record<string, readonly string[]>>,
  levelOf: (soundId: string) => number | undefined,
  silencedIds: ReadonlySet<string>,
): Record<string, number | null> {
  const levels: Record<string, number | null> = {};
  for (const [sourceId, soundIds] of Object.entries(sourceSounds)) {
    let energy = 0;
    for (const id of soundIds) {
      if (silencedIds.has(id)) continue;
      const level = levelOf(id);
      if (level === undefined) continue; // the sound was deleted since the run
      energy += dbToEnergy(level);
    }
    levels[sourceId] = energy > 0 ? energyToDb(energy) : null;
  }
  return levels;
}
