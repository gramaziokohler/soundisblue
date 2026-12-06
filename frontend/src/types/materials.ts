/**
 * Material Assignment Types
 * 
 * Type definitions for hierarchical acoustic material assignment
 * in the Precise Acoustics mode.
 */

/**
 * Acoustic material definition with absorption coefficient
 * Materials are fetched from backend API (single source of truth in backend/config/constants.py)
 * @see backend/config/constants.py PYROOMACOUSTICS_MATERIALS
 */
export interface AcousticMaterial {
  id: string;
  name: string;
  /** Absorption coefficient (0-1, higher = more absorption) */
  absorption: number;
  /**
   * Category the backend files the material under (the pyroomacoustics database's own names, e.g.
   * "Floor coverings", "Glazing", "Reference"); `Custom` = user-defined. Absent when the API sent none.
   */
  category?: string;
  /** Optional description */
  description?: string;
  /** Per-frequency absorption coefficients (0-1), indexed by center_freqs */
  coeffs?: number[];
  /** Octave-band center frequencies in Hz matching coeffs (e.g. [125,250,500,1000,2000,4000,8000]) */
  center_freqs?: number[];
  /** User-defined material (id starts with CUSTOM_MATERIAL.ID_PREFIX) */
  isCustom?: boolean;
  /** Custom material known only from a shared soundscape snapshot — not in my library */
  isShared?: boolean;
}

/** One item of GET /api/pyroomacoustics/materials, before `useAcousticsMaterials` maps it to an AcousticMaterial. */
export interface MaterialApiItem {
  id: string;
  name: string;
  description?: string;
  category?: string;
  absorption: number;
  coeffs?: number[];
  center_freqs?: number[];
}

/** Per-band absorption of a custom material, as sent inline with a simulation request. */
export interface CustomMaterialCoefficients {
  coeffs: number[];
  center_freqs: number[];
}

/** User-defined material as returned by GET /api/me/materials (and stored in soundscape snapshots). */
export interface CustomMaterialRecord extends CustomMaterialCoefficients {
  id: string;
  name: string;
  description: string;
  absorption: number;
  category: 'Custom';
  created_at?: string;
  updated_at?: string;
}

/** Create / update payload of a custom material (one coefficient per CUSTOM_MATERIAL.CENTER_FREQS band). */
export interface CustomMaterialInput {
  name: string;
  description: string;
  coeffs: number[];
}

/**
 * Selected face/entity for highlighting and UI interaction
 */
export interface SelectedGeometry {
  type: 'face' | 'entity' | 'layer' | 'global';
  faceIndex?: number;
  entityIndex?: number;
  layerId?: string;
}
