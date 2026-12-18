'use client';

/** Composer chip that says where in the model the scene happens and opens the menu to pick objects or draw an area. */

import { useState } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { NestedMenu, type NestedMenuItem } from '@/components/ui/NestedMenu';
import type { SceneScope } from '@/types/sceneWorkflow';
import { isSceneScopeEmpty, sceneScopeLabel } from '@/utils/sceneScope';
import { ContextChip } from './ContextChip';
import type { ComposerScopeControls } from './useComposerScope';

const MENU_GAP_PX = 4;
const WHERE_TIP = 'Where the scene happens: the whole model, around objects you pick, or inside an area you draw';

export interface WhereChipProps {
  scope: SceneScope;
  controls: ComposerScopeControls;
}

/**
 * WhereChip Component
 *
 * "Whole model" by default; its menu starts picking objects (the scene's activity is centred around them) or
 * drawing an area (a boundary) in the viewer. With a scope set, the chip shows it ("3 objects", "Area · 38 m²") and
 * a × (on hover) goes back to the whole model.
 *
 * Usage:
 * ```tsx
 * <WhereChip scope={options.scope} controls={scopeControls} />
 * ```
 */
export function WhereChip({ scope, controls }: WhereChipProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const inPhase = controls.picking || controls.drawing;
  const empty = isSceneScopeEmpty(scope);
  const label = controls.picking ? 'Picking objects…' : controls.drawing ? 'Drawing area…' : sceneScopeLabel(scope);

  const toggleMenu = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setMenu((m) => (m ? null : { x: rect.left, y: rect.bottom + MENU_GAP_PX }));
  };

  const items: NestedMenuItem[] = [
    { kind: 'radio', key: 'whole', label: 'Whole model', checked: empty && !inPhase, onSelect: controls.clear },
    {
      kind: 'radio',
      key: 'objects',
      label: 'Pick objects…',
      title: 'The scene happens around the objects you pick; other objects stay usable',
      checked: controls.picking || scope.objectIds.length > 0,
      onSelect: controls.startPick,
    },
    {
      kind: 'radio',
      key: 'area',
      label: 'Draw area…',
      title: 'Every sound of the scene stays inside the area you draw on the model',
      checked: controls.drawing || scope.area !== null,
      onSelect: controls.startDraw,
    },
  ];

  return (
    <>
      {empty && !inPhase ? (
        <HoverTip label={WHERE_TIP}>
          <button
            type="button"
            className="bubble-chip"
            onClick={(e) => toggleMenu(e.currentTarget)}
            data-nested-menu=""
            aria-haspopup="menu"
            aria-expanded={menu !== null}
          >
            {label}
          </button>
        </HoverTip>
      ) : (
        <ContextChip
          title={WHERE_TIP}
          onClick={(e) => toggleMenu(e.currentTarget)}
          hasMenu
          menuOpen={menu !== null}
          trailingLabel="Back to the whole model"
          onTrailing={controls.clear}
        >
          {label}
        </ContextChip>
      )}
      {menu && <NestedMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}
