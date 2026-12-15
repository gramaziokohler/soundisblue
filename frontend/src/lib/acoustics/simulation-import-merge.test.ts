import { describe, expect, it } from 'vitest';
import {
  importedAssignments,
  importedCardFields,
  importedCardSettings,
  importedListeners,
  importedMaterialInput,
  importedReceiverId,
  importedSoundCards,
  importedSoundConfigId,
  matchObjects,
  materialsInUse,
  unmatchedObjectsWarning,
  type ModelLayerRef,
  type ModelObjectRef,
} from '@/lib/acoustics/simulation-import-merge';
import type { SimulationBundle, SimulationImportResult } from '@/types/simulationBundle';
import type { SoundscapeIRMetadata } from '@/types/soundscape';
import { CUSTOM_MATERIAL } from '@/utils/constants';
import { computeSourceKey } from '@/utils/positionKey';

const RHINO_ID = '6F1C2A8E-0B1D-4C55-9F8E-1A2B3C4D5E6F';
const IMPORT_ID = 'abcdef0123456789abcdef0123456789';

function bundle(changes: Partial<SimulationBundle> = {}): SimulationBundle {
  return {
    format: 'compas_acoustics.simulation',
    version: 1,
    generator: { name: 'compas_acoustics', version: '2.1.0' },
    name: 'Hall test',
    created: '',
    length_unit: 'm',
    up_axis: 'z',
    method: 'ambisonics',
    settings: { image_source_order: 3, n_rays: 5000, seed: 7 },
    sampling_rate: 48000,
    frequency_bands: [125, 250, 500, 1000, 2000, 4000, 8000],
    materials: [
      { name: 'Concrete', absorption: [0.01, 0.01, 0.02, 0.02, 0.02, 0.03, 0.04], scattering: [0.1, 0.3], transmission: [] },
      { name: 'Wood', absorption: [0.3, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1], scattering: [], transmission: [] },
      { name: 'Unused', absorption: [0.5], scattering: [], transmission: [] },
    ],
    objects: [
      { id: 'wall', name: 'Wall', group: 'Walls', role: 'boundary', material: 'Concrete', external_id: RHINO_ID },
      { id: 'panel', name: 'Panel', group: null, role: 'boundary', material: 'Wood', external_id: null },
      { id: 'door', name: 'Door', group: 'Doors', role: 'boundary', material: 'Wood', external_id: 'not-in-model' },
      { id: 'air', name: 'Air', group: null, role: 'boundary', material: null, external_id: null },
    ],
    sources: [{ id: 'S1', name: 'Speaker', position: [1, 2, 1.5] }],
    receivers: [
      { id: 'R1', name: 'Seat 1', position: [4, 2, 1.2] },
      { id: 'R2', name: '', position: [6, 3, 1.2] },
    ],
    responses: [],
    ...changes,
  };
}

function ir(id: string, channels: number): SoundscapeIRMetadata {
  return {
    id, url: `/project-files/s/p/ir_files/${id}.wav`, filename: `${id}.wav`, name: id, format: channels === 1 ? 'mono' : 'foa',
    channels, original_channels: channels, sample_rate: 48000, duration: 0.5, file_size: 1000, peak_amplitude: 2.5,
    acoustic_parameters: { t30: 0.5 },
  };
}

function result(b: SimulationBundle = bundle(), irs = [
  { source_id: 'S1', receiver_id: 'R1', ir: ir('a', 1) },
  { source_id: 'S1', receiver_id: 'R2', ir: ir('b', 4) },
]): SimulationImportResult {
  return { status: 'imported', project_id: 'p', import_id: IMPORT_ID, file_name: 'hall.zip', bundle: b, irs, warnings: [] };
}

const LAYERS: ModelLayerRef[] = [
  { id: 'l1', name: 'Walls', path: 'Building::Walls' },
  { id: 'l2', name: 'Doors', path: 'Building::Doors' },
];

describe('matchObjects', () => {
  it('matches the external id exactly, keeping its case', () => {
    const objects: ModelObjectRef[] = [{ id: RHINO_ID, name: 'x', layer: 'l1' }];
    expect(matchObjects(bundle(), objects, LAYERS).modelIdByObject.get('wall')).toBe(RHINO_ID);
    const lower: ModelObjectRef[] = [{ id: RHINO_ID.toLowerCase(), name: 'x', layer: 'l1' }];
    expect(matchObjects(bundle(), lower, LAYERS).modelIdByObject.has('wall')).toBe(false);
  });

  it('falls back to a unique name, on the layer of the group when there is one', () => {
    const objects: ModelObjectRef[] = [
      { id: 'm-panel', name: 'Panel', layer: 'l1' },
      { id: 'm-door-1', name: 'Door', layer: 'l1' },
      { id: 'm-door-2', name: 'Door', layer: 'l2' },
      { id: 'm-wall', name: 'Wall', layer: 'l1' },
    ];
    const { modelIdByObject, unmatched } = matchObjects(bundle(), objects, LAYERS);
    expect(modelIdByObject.get('panel')).toBe('m-panel');
    expect(modelIdByObject.get('door')).toBe('m-door-2');
    expect(modelIdByObject.get('wall')).toBe('m-wall'); // its Rhino id is not in the model
    expect(modelIdByObject.has('air')).toBe(false); // no material: not looked for
    expect(unmatched).toEqual([]);
  });

  it('matches a group by layer path too', () => {
    const b = bundle({ objects: [{ id: 'd', name: 'Door', group: 'Building::Doors', role: 'boundary', material: 'Wood', external_id: null }] });
    const objects: ModelObjectRef[] = [{ id: 'm1', name: 'Door', layer: 'l1' }, { id: 'm2', name: 'Door', layer: 'l2' }];
    expect(matchObjects(b, objects, LAYERS).modelIdByObject.get('d')).toBe('m2');
  });

  it('reports objects whose name is missing or not unique', () => {
    const objects: ModelObjectRef[] = [
      { id: 'm1', name: 'Panel', layer: 'l1' },
      { id: 'm2', name: 'Panel', layer: 'l2' },
    ];
    const { unmatched } = matchObjects(bundle(), objects, LAYERS);
    expect(unmatched.map((o) => o.id)).toEqual(['wall', 'panel', 'door']);
    const warning = unmatchedObjectsWarning(unmatched, true);
    expect(warning).toContain('3 object(s)');
    expect(warning).toContain('Wall, Panel, Door');
    expect(unmatchedObjectsWarning(unmatched, false)).toContain('no model');
    expect(unmatchedObjectsWarning([], true)).toBeNull();
  });

  it('shortens a long list of names', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `o${i}`, name: `Obj ${i}`, group: null, role: 'boundary', material: 'Wood', external_id: null,
    }));
    expect(unmatchedObjectsWarning(many, true)).toContain('and 3 more');
  });
});

describe('materials', () => {
  it('creates only the materials objects use, resampled to the library bands', () => {
    expect(materialsInUse(bundle()).map((m) => m.name)).toEqual(['Concrete', 'Wood']);
    const input = importedMaterialInput(bundle().materials[1], bundle().frequency_bands);
    expect(input.name).toBe('Wood');
    expect(input.coeffs).toEqual([0.3, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1]);
  });

  it('interpolates other bands and clamps', () => {
    const material = { name: 'x', absorption: [0.2, 1.4], scattering: [], transmission: [] };
    const coeffs = importedMaterialInput(material, [250, 1000]).coeffs;
    expect(coeffs[0]).toBe(0.2); // below the first band: flat
    expect(coeffs[2]).toBeCloseTo(0.8); // 500 Hz: halfway in log frequency
    expect(coeffs[3]).toBe(CUSTOM_MATERIAL.COEFF_MAX);
    const broken = importedMaterialInput({ ...material, absorption: [0.1] }, [250, 1000]).coeffs;
    expect(broken.every((c) => c === CUSTOM_MATERIAL.DEFAULT_COEFF)).toBe(true);
  });

  it('assigns materials and mean scattering to the matched model objects', () => {
    const ids = new Map([['wall', 'm-wall'], ['panel', 'm-panel']]);
    const materials = new Map([['Concrete', 'user_1'], ['Wood', 'user_2']]);
    const assigned = importedAssignments(bundle(), ids, materials);
    expect(assigned.materials).toEqual({ 'm-wall': 'user_1', 'm-panel': 'user_2' });
    expect(assigned.scattering).toEqual({ 'm-wall': 0.2 });
  });
});

describe('settings', () => {
  it('reads the bundle settings for the compas_acoustics engine', () => {
    const s = importedCardSettings(bundle());
    expect(s).toMatchObject({ engine: 'compas_acoustics', simulation_mode: 'foa', max_order: 3, n_rays: 5000, seed: 7 });
    expect(importedCardSettings(bundle({ method: 'mono', settings: {} }))).toMatchObject({ simulation_mode: 'mono', max_order: 2 });
  });

  it('takes the ambisonic order from the responses when the settings lack it', () => {
    const response = {
      source_id: 'S1', receiver_id: 'R1', file: 'irs/a.wav', channels: 16, sample_rate: 48000,
      format: 'ambisonic' as const, ambisonic_order: 3, channel_order: 'acn', normalization: 'sn3d', gain_to_raw: 0.1,
    };
    expect(importedCardSettings(bundle({ responses: [response] }))).toMatchObject({ simulation_mode: 'hoa', ambisonic_order: 3 });
  });
});

describe('listeners, sound cards and the card', () => {
  it('makes one listener per receiver and one sound card per source, with ids of this import', () => {
    const listeners = importedListeners(result());
    expect(listeners.map((l) => l.id)).toEqual([importedReceiverId(IMPORT_ID, 'R1'), importedReceiverId(IMPORT_ID, 'R2')]);
    expect(listeners[0].id).toBe('simimport_abcdef01_R1');
    expect(listeners[1].name).toBe('R2');
    expect(listeners[0].position).toEqual([4, 2, 1.2]);
    const cards = importedSoundCards(result(), []);
    expect(cards).toEqual([{ config_id: importedSoundConfigId(IMPORT_ID, 'S1'), display_name: 'Speaker', position: [1, 2, 1.5] }]);
  });

  it('gives no sound card to a source that already has a sound', () => {
    expect(importedSoundCards(result(), [[1.2, 2, 1.5]])).toEqual([]);
    expect(importedSoundCards(result(), [[3, 2, 1.5]])).toHaveLength(1);
  });

  it('completes the card with an IR per source position and listener', () => {
    const { fields, warnings } = importedCardFields(result(), { materials: { m: 'user_1' }, scattering: {} }, 'T30 0.50 s', 42);
    expect(warnings).toEqual([]);
    expect(fields.state).toBe('completed');
    expect(fields.display_name).toBe('Hall test');
    expect(fields.importedIRIds).toEqual(['a', 'b']);
    expect(fields.speckleMaterialAssignments).toEqual({ m: 'user_1' });
    const key = computeSourceKey([1, 2, 1.5]);
    const row = fields.sourceReceiverIRMapping?.[key] ?? {};
    expect(Object.keys(row)).toEqual([importedReceiverId(IMPORT_ID, 'R1'), importedReceiverId(IMPORT_ID, 'R2')]);
    expect(row[importedReceiverId(IMPORT_ID, 'R2')]).toMatchObject({
      format: 'foa', channels: 4, sampleRate: 48000, peak_amplitude: 2.5, channelOrdering: 'AmbiX',
      acoustic_parameters: { t30: 0.5 },
    });
    expect(fields.simulationPositions?.soundToPosKey).toEqual({ [importedSoundConfigId(IMPORT_ID, 'S1')]: key });
    expect(fields.simulationResults).toContain('2 impulse responses');
    expect(fields.simulationResults).toContain('T30 0.50 s');
    expect(fields.completedAt).toBe(42);
  });

  it('keeps the default settings of a scene exported without a simulation', () => {
    const scene = bundle({ method: null, settings: {}, responses: [] });
    expect(importedCardSettings(scene)).toBeNull();
    const { fields } = importedCardFields(result(scene, []), { materials: {}, scattering: {} }, '', 1);
    expect(fields.state).toBe('before-simulation');
    expect('settings' in fields).toBe(false);
  });

  it('leaves the card ready to run when the bundle has no responses', () => {
    const { fields } = importedCardFields(result(bundle({ name: '' }), []), { materials: {}, scattering: {} }, '', 1);
    expect(fields.state).toBe('before-simulation');
    expect(fields.display_name).toBe('hall');
    expect(fields.sourceReceiverIRMapping).toBeUndefined();
  });

  it('warns about a source that shares a position key with another', () => {
    const b = bundle({
      sources: [{ id: 'S1', name: 'Speaker', position: [1, 2, 1.5] }, { id: 'S2', name: 'Twin', position: [1.05, 2, 1.5] }],
    });
    const irs = [
      { source_id: 'S1', receiver_id: 'R1', ir: ir('a', 1) },
      { source_id: 'S2', receiver_id: 'R1', ir: ir('c', 1) },
    ];
    const { fields, warnings } = importedCardFields(result(b, irs), { materials: {}, scattering: {} }, '', 1);
    expect(fields.importedIRIds).toEqual(['a']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Twin');
  });
});
