/**
 * Writes an imported compas_acoustics simulation (`SimulationImportResult`) to the stores: custom materials, then,
 * without an undo step (a result, like a finished run), listeners, sound cards without audio and one completed
 * geometric card. The shapes come from `simulation-import-merge.ts`.
 *
 * Used by `useSimulationImport` when its job ends and by `useJobRecovery` when the job ended while the page was away.
 * Applying the same result twice changes nothing the second time: the card id is the import's.
 */

import {
  importedAssignments,
  importedCardFields,
  importedCardId,
  importedListeners,
  importedMapping,
  importedMaterialInput,
  importedSoundCards,
  matchObjects,
  materialsInUse,
  unmatchedObjectsWarning,
} from '@/lib/acoustics/simulation-import-merge';
import {
  runWithoutUndo,
  useAcousticsSimulationStore,
  useCustomMaterialStore,
  useModelStore,
  useReceiversStore,
  useSoundscapeStore,
} from '@/store';
import type { SimulationConfig } from '@/types/acoustics';
import type { CustomMaterialInput } from '@/types/materials';
import type { SimulationBundle, SimulationImportResult } from '@/types/simulationBundle';
import type { SoundGenerationConfig } from '@/types';
import { resultsTextOfMapping } from '@/utils/acousticMetrics';
import { DEFAULT_GUIDANCE_SCALE, DEFAULT_SEED_COPIES } from '@/utils/constants';
import { captureGenerationSignature } from '@/utils/generationSignature';

export interface AppliedSimulationImport {
  /** False when another project is open now, or the card exists already. */
  applied: boolean;
  /** For the user: the job's, then those of the merge. */
  warnings: string[];
}

const sameCoeffs = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

/** Library id of each material the bundle's objects use: an entry of the same name and coefficients, else a new one. */
async function ensureMaterials(bundle: SimulationBundle): Promise<Map<string, string>> {
  await useCustomMaterialStore.getState().load();
  const idByName = new Map<string, string>();
  for (const material of materialsInUse(bundle)) {
    const input: CustomMaterialInput = importedMaterialInput(material, bundle.frequency_bands);
    const existing = useCustomMaterialStore.getState().library
      .find((m) => m.name === input.name && sameCoeffs(m.coeffs, input.coeffs));
    const record = existing ?? (await useCustomMaterialStore.getState().create(input));
    idByName.set(material.name, record.id);
  }
  return idByName;
}

function applyListeners(result: SimulationImportResult): void {
  const { receivers, restoreReceivers } = useReceiversStore.getState();
  const known = new Set(receivers.map((r) => r.id));
  const added = importedListeners(result).filter((l) => !known.has(l.id));
  if (added.length > 0) restoreReceivers([...receivers, ...added]);
}

function applySoundCards(result: SimulationImportResult): void {
  const { soundConfigs, globalDuration, globalSteps } = useSoundscapeStore.getState();
  const known = new Set(soundConfigs.map((c) => c.config_id));
  const positions = soundConfigs.flatMap((c) => (c.position ? [c.position] : []));
  const added: SoundGenerationConfig[] = importedSoundCards(result, positions)
    .filter((c) => !known.has(c.config_id))
    .map((c) => ({
      config_id: c.config_id,
      prompt: '',
      display_name: c.display_name,
      position: c.position,
      duration: globalDuration,
      guidance_scale: DEFAULT_GUIDANCE_SCALE,
      negative_prompt: '',
      seed_copies: DEFAULT_SEED_COPIES,
      steps: globalSteps,
      type: 'text-to-audio',
    }));
  if (added.length > 0) useSoundscapeStore.setState({ soundConfigs: [...soundConfigs, ...added] });
}

function applyCard(
  result: SimulationImportResult,
  assignments: { materials: Record<string, string>; scattering: Record<string, number> },
): string[] {
  const { mapping } = importedMapping(result);
  const { fields, warnings } = importedCardFields(result, assignments, resultsTextOfMapping(mapping), Date.now());
  const sim = useAcousticsSimulationStore.getState();
  sim.handleAddConfig('pyroomacoustics');
  const index = useAcousticsSimulationStore.getState().simulationConfigs.length - 1;
  const id = importedCardId(result.import_id);
  // The fields are the geometric card's (its assignments are untyped extras of every engine card, as in a run).
  sim.handleUpdateConfig(index, { ...fields, id, simulationInstanceId: id } as Partial<SimulationConfig>);
  if (fields.state === 'completed') {
    // The result belongs to the inputs it was imported with: the card must not read as outdated.
    const card = useAcousticsSimulationStore.getState().simulationConfigs[index];
    sim.handleUpdateConfig(index, captureGenerationSignature(card) as Partial<SimulationConfig>);
  }
  return warnings;
}

/** Apply the result to the open project; see the module comment. */
export async function applySimulationImport(result: SimulationImportResult): Promise<AppliedSimulationImport> {
  const isOpen = () => useModelStore.getState().project?.project_id === result.project_id;
  const hasCard = () =>
    useAcousticsSimulationStore.getState().simulationConfigs.some((c) => c.id === importedCardId(result.import_id));
  if (!isOpen() || hasCard()) return { applied: false, warnings: result.warnings };

  const manifest = useModelStore.getState().manifest;
  const { modelIdByObject, unmatched } = matchObjects(result.bundle, manifest?.objects ?? [], manifest?.layers ?? []);
  const materialIdByName = await ensureMaterials(result.bundle);
  if (!isOpen() || hasCard()) return { applied: false, warnings: result.warnings }; // changed while materials saved

  const assignments = importedAssignments(result.bundle, modelIdByObject, materialIdByName);
  const cardWarnings = runWithoutUndo(() => {
    applyListeners(result);
    applySoundCards(result);
    return applyCard(result, assignments);
  });
  const unmatchedWarning = unmatchedObjectsWarning(unmatched, manifest !== null);
  return {
    applied: true,
    warnings: [...result.warnings, ...cardWarnings, ...(unmatchedWarning ? [unmatchedWarning] : [])],
  };
}
