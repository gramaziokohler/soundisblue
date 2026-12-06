/**
 * Render smoke tests of the geometric-acoustics panels (server renderer, no DOM): every state a
 * card can be in must render without throwing and show what it promises. Effects do not run here,
 * so this covers the render path only — not the 3D overlay or pointer handling.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAcousticPathsStore } from '@/store/acousticPathsStore';

// The store barrel and the materials summary pull in the Speckle viewer, which does not load
// outside a browser. The panels only need the paths store and the global sound speed.
// Under the server renderer a zustand hook returns the store's INITIAL state, so the mock reads
// the current state instead (what a mounted component would see).
vi.mock('@/store', async () => {
  const { useAcousticPathsStore: real } = await import('@/store/acousticPathsStore');
  type State = ReturnType<typeof real.getState>;
  const hook = <T,>(selector: (s: State) => T): T => selector(real.getState());
  const materials = { materialAssignments: new Map<string, string>(), availableMaterials: [] };
  return {
    useAcousticPathsStore: Object.assign(hook, { getState: real.getState, setState: real.setState }),
    useAcousticMaterialStore: <T,>(selector: (s: typeof materials) => T): T => selector(materials),
    // The help cards of the controls ask whether this is the share view (it is not)
    useShareViewStore: <T,>(selector: (s: { isShareView: boolean }) => T): T => selector({ isShareView: false }),
    selectIsShareView: (s: { isShareView: boolean }) => s.isShareView,
  };
});
vi.mock('@/store/uiStore', () => ({ useUIStore: (selector: (s: { globalSoundSpeed: number }) => unknown) => selector({ globalSoundSpeed: 343 }) }));
import { GeometricEngineSettings } from './GeometricEngineSettings';
import type { EngineCapabilities } from '@/lib/acoustics/geometric-engine';

const CAPS: EngineCapabilities = {
  default: 'compas_acoustics',
  engines: {
    compas_acoustics: { available: true, modes: ['mono', 'foa', 'hoa'], diffraction: ['off', 'udfa', 'btms'], tails: [], max_ambisonic_order: 3 },
    pyroomacoustics: { available: true, modes: ['mono', 'foa'], diffraction: ['off'], tails: [], max_ambisonic_order: 1 },
  },
};

const reset = () => useAcousticPathsStore.setState({
  payloads: {}, hovered: null, selected: null, capabilities: CAPS, capabilitiesLoaded: true,
});

const engine = (settings: Record<string, unknown>, over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(GeometricEngineSettings, {
  settings: { simulation_mode: 'mono', ...settings } as never, onChange: () => undefined, onChangeMany: () => undefined, isModified: () => false, ...over,
}));

describe('engine settings', () => {
  beforeEach(reset);

  it('shows diffraction for mono and adds the reverb tail for ambisonic output', () => {
    const mono = engine({});
    expect(mono).toContain('Edge diffraction');
    expect(mono).not.toContain('Reverb tail');
    const foa = engine({ simulation_mode: 'foa', tail: 'eyring' });
    expect(foa).toContain('Reverb tail');
    // The tail's hint opens as a hover tip (not in the static markup); the select shows the chosen tail.
    expect(foa).toContain('Statistical, Eyring');
  });

  it('orders reverb tail, edge diffraction, then Additional settings with air absorption above the custom air group and the extra controls last', () => {
    // 'inline' renders the group body (the collapsed link variant does not)
    const markup = engine({ simulation_mode: 'foa', air_temperature: 25 }, {
      additionalVariant: 'inline',
      airAbsorption: createElement('i', null, 'AIRABS'),
      additionalExtra: createElement('i', null, 'PARALLEL'),
    });
    const order = ['Reverb tail', 'Edge diffraction', 'AIRABS', 'Custom air temperature', 'Temperature', 'Relative humidity', 'Seed', 'PARALLEL']
      .map((text) => markup.indexOf(text));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('shows the humidity only with the custom air temperature', () => {
    expect(engine({ air_temperature: 25 }, { additionalVariant: 'inline' })).toContain('Relative humidity');
    expect(engine({}, { additionalVariant: 'inline' })).not.toContain('Relative humidity');
  });

  it('marks the labels that have a help card with the doc entry', () => {
    const markup = engine({ simulation_mode: 'foa' });
    expect(markup).toContain('<span class="help-label">Edge diffraction</span>');
    expect(markup).toContain('<span class="help-label">Reverb tail</span>');
  });

  it('says what the run will change', () => {
    expect(engine({ diffraction: 'btms' })).toContain('BTMS diffraction needs an ambisonic output');
    const praEngine = engine({ simulation_mode: 'hoa', diffraction: 'udfa', engine: 'pyroomacoustics' });
    expect(praEngine).toContain('Higher-order ambisonics needs compas_acoustics');
    expect(praEngine).toContain('Edge diffraction needs compas_acoustics');
    expect(praEngine).not.toContain('Reverb tail'); // engine=pra has no FDN reverb-tail control
    const soaMoments = engine({ simulation_mode: 'hoa', ambisonic_order: 2, tail: 'moments' });
    expect(soaMoments).toContain('tail is first order only');
    expect(engine({ simulation_mode: 'foa', tail: 'moments' })).not.toContain('first order only');
  });

  it('renders before the capabilities are known', () => {
    useAcousticPathsStore.setState({ capabilities: null });
    expect(engine({ simulation_mode: 'foa' })).toContain('Reverb tail');
  });
});
