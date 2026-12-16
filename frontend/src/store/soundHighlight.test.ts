import { beforeEach, describe, expect, it } from 'vitest';
import { useUIStore, selectHighlightedSoundIndex } from './uiStore';

const ui = () => useUIStore.getState();
const highlighted = () => selectHighlightedSoundIndex(useUIStore.getState());

describe('sound highlight (yellow sphere / dome / label)', () => {
  beforeEach(() => {
    useUIStore.setState({ soundFocus: null, expandedSoundCardIndex: null, soundHighlightDismissed: false });
  });

  it('follows the focused sound, else the expanded card', () => {
    ui().setExpandedSoundCardIndex(2);
    expect(highlighted()).toBe(2);
    ui().focusSound(5, 'scene');
    expect(highlighted()).toBe(5);
  });

  it('is dropped by a deselect in the 3D view even while the card stays expanded', () => {
    ui().setExpandedSoundCardIndex(3);
    ui().focusSound(3, 'scene');
    ui().dismissSoundHighlight();
    expect(highlighted()).toBeNull();
    expect(ui().soundFocus).toBeNull();
  });

  it('comes back with the next focus or card expansion', () => {
    ui().focusSound(1, 'scene');
    ui().dismissSoundHighlight();
    ui().focusSound(1, 'scene');
    expect(highlighted()).toBe(1);

    ui().dismissSoundHighlight();
    ui().setExpandedSoundCardIndex(4);
    expect(highlighted()).toBe(4);
  });
});
