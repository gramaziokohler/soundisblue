/**
 * What the signed-in account's plan lets it do, from the auth mode and `GET /api/me`. Pure, so every case is tested
 * without React: `hooks/usePlan.ts` reads it in components, `currentPlanAccess()` in stores and services.
 *
 * Only a free account in Clerk mode is limited. The cloudflare and dev modes, members, and a page without an
 * account (the share view, which `useCanEdit()` governs) get everything, exactly as before accounts existed.
 */

import type { AuthMode, CardType, GenerationAllowance, Me } from '@/types';
import { PLAN } from '@/utils/constants';

export interface PlanAccess {
  isFree: boolean;
  /** Null for members and outside Clerk mode: nothing is counted. */
  generations: GenerationAllowance | null;
  /** Model upload, `.sibproj` import, model versions and model analysis. */
  canImport: boolean;
  /** The simulation engines (ray tracing, wave, hybrid), their results' tools and directivities. */
  canSimulate: boolean;
  /** Importing, listing, playing and deleting one's own impulse responses; also the free plan's. */
  canImportImpulseResponses: boolean;
  /** Scene-edit chat, custom voices, sounds outside a scene, SA3 transform, sound events, model choice. */
  canUseMemberTools: boolean;
}

const FULL_ACCESS: PlanAccess = {
  isFree: false,
  generations: null,
  canImport: true,
  canSimulate: true,
  canImportImpulseResponses: true,
  canUseMemberTools: true,
};

export function planAccess(authMode: AuthMode | null, me: Me | null): PlanAccess {
  if (authMode !== 'clerk' || me === null || me.plan !== 'free') return FULL_ACCESS;
  return {
    isFree: true,
    generations: me.generations ?? null,
    canImport: false,
    canSimulate: false,
    canImportImpulseResponses: true,
    canUseMemberTools: false,
  };
}

/** Why a free account cannot start a scene now, or null when it can (members always can). */
export type SceneStartBlock = 'no_generations' | 'running' | null;

export function generationsLeft(generations: GenerationAllowance): number {
  return Math.max(0, generations.limit - generations.used);
}

export function sceneStartBlock(access: PlanAccess): SceneStartBlock {
  const { generations } = access;
  if (!access.isFree || generations === null) return null;
  if (generationsLeft(generations) === 0) return 'no_generations';
  if (generations.running) return 'running';
  return null;
}

/** Why the start of a scene is disabled now, for its tooltip and screen readers; null when it may start. */
export function sceneStartBlockText(block: SceneStartBlock): string | null {
  if (block === 'no_generations') return PLAN.NO_GENERATIONS_LEFT;
  if (block === 'running') return PLAN.RUNNING;
  return null;
}

export type PlanFeature = keyof typeof PLAN.FEATURES;

/** "Part of full accounts: importing models and project files", for tooltips, disabled options and card errors. */
export function planLockText(feature: PlanFeature): string {
  return `${PLAN.LOCKED}: ${PLAN.FEATURES[feature]}`;
}

/**
 * Why a simulation card type is locked for this account, or null when it may be added. A free account keeps
 * Resonance (it runs in the browser) and the import of impulse responses (`PLAN.FREE_SIMULATION_TYPES`); the engines
 * stay with members.
 */
export function simulationTypeLock(access: PlanAccess, type: CardType): PlanFeature | null {
  if (access.canSimulate) return null;
  return (PLAN.FREE_SIMULATION_TYPES as readonly CardType[]).includes(type) ? null : 'simulation';
}

/** The sentence of a locked simulation type, for its tooltip and screen readers; null when it is open. */
export function simulationTypeLockText(access: PlanAccess, type: CardType): string | null {
  const feature = simulationTypeLock(access, type);
  return feature === null ? null : planLockText(feature);
}

type ModelKind = keyof typeof PLAN.FREE_MODELS;

/** The model a request uses: the chosen one, or the fixed default of a free account. */
export function modelForPlan(access: PlanAccess, kind: ModelKind, chosen: string): string {
  return access.isFree ? PLAN.FREE_MODELS[kind] : chosen;
}
