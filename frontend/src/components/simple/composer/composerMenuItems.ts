/** Items of the composer's "+" menu: models, scenario surprise, sound detail, atmosphere, space typology and adding a picture. */

import type { NestedMenuItem } from '@/components/ui/NestedMenu';
import type { usePlan } from '@/hooks/usePlan';
import { planLockText } from '@/lib/plan/planAccess';
import { chooseModel } from '@/lib/user-preferences-sync';
import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import {
  AUDIO_MODEL_ELEVENLABS,
  AUDIO_MODEL_NAMES,
  ELEVENLABS_UNAVAILABLE,
  FOLEY_SOUND_DETAIL_HINT,
  FOLEY_SOUND_DETAIL_OPTIONS,
  LLM_MODEL_NAMES,
  likelinessToSurprise,
  SCENARIO_SURPRISE,
  SCENE_LIVELINESS_HINT,
  SCENE_LIVELINESS_OPTIONS,
  SIMPLE_MODE,
} from '@/utils/constants';

export interface ComposerMenuArgs {
  options: SceneWorkflowOptions;
  patch: (p: Partial<SceneWorkflowOptions>) => void;
  access: ReturnType<typeof usePlan>;
  /** Models in effect for the account (a free account uses the default ones). */
  audioModel: string;
  llmModel: string;
  elevenLabsAvailable: boolean;
  /** Opens the file picker; the item shows only while no picture is attached (the picture's chip has the rest). */
  onAddImage: () => void;
  /** Space typology row (with a model the account may re-analyze), shown even when there is none or it was removed. */
  typology: ComposerTypologyRow | null;
}

/** The "+" menu's Space typology row: the chip is the quick way, this row is always there. */
interface ComposerTypologyRow {
  /** Typology in effect ('' when there is none, or when it was removed and is inferred again on send). */
  value: string;
  /** Removed: the model is analyzed again on send and the LLM names the space. */
  reanalyzeOnSend: boolean;
  /** A typology written in the row; '' removes it. */
  onCommit: (typology: string) => void;
}

/** The "+" menu of the scene composer. */
export function buildComposerMenuItems({
  options,
  patch,
  access,
  audioModel,
  llmModel,
  elevenLabsAvailable,
  onAddImage,
  typology,
}: ComposerMenuArgs): NestedMenuItem[] {
  const livelinessOption = SCENE_LIVELINESS_OPTIONS.find((o) => o.value === options.liveliness) ?? SCENE_LIVELINESS_OPTIONS[0];
  const lockedModels: NestedMenuItem[] = [{ kind: 'label', key: 'models-locked', label: planLockText('models') }];
  const audioModelItems: NestedMenuItem[] = SIMPLE_MODE.AUDIO_MODEL_OPTIONS.map((m): NestedMenuItem =>
    // ElevenLabs needs a key typed in Settings or one on the server: without either it says how to get one.
    m === AUDIO_MODEL_ELEVENLABS && !elevenLabsAvailable
      ? { kind: 'label', key: m, label: `${AUDIO_MODEL_NAMES[m]}: needs a key`, title: ELEVENLABS_UNAVAILABLE }
      : {
          kind: 'radio',
          key: m,
          label: AUDIO_MODEL_NAMES[m] ?? m,
          checked: audioModel === m,
          onSelect: () => chooseModel('audioModel', m),
        },
  );

  return [
    {
      kind: 'submenu',
      key: 'audio-model',
      label: 'Text-to-audio model',
      hint: AUDIO_MODEL_NAMES[audioModel],
      items: access.canUseMemberTools ? audioModelItems : lockedModels,
    },
    {
      kind: 'submenu',
      key: 'llm-model',
      label: 'LLM model',
      hint: LLM_MODEL_NAMES[llmModel],
      items: access.canUseMemberTools
        ? SIMPLE_MODE.LLM_MODEL_OPTIONS.map((m) => ({
          kind: 'radio' as const,
          key: m,
          label: LLM_MODEL_NAMES[m] ?? m,
          checked: llmModel === m,
          onSelect: () => chooseModel('llmModel', m),
        }))
        : lockedModels,
    },
    {
      kind: 'submenu',
      key: 'scenario',
      label: 'Scenario',
      hint: `${SCENARIO_SURPRISE.LABEL} ${likelinessToSurprise(options.likeliness)}/${SIMPLE_MODE.SCENARIO_LIKELINESS_MAX}`,
      title: SCENARIO_SURPRISE.HINT,
      items: [
        {
          kind: 'stepper',
          key: 'likeliness',
          label: SCENARIO_SURPRISE.LABEL,
          value: likelinessToSurprise(options.likeliness),
          min: SIMPLE_MODE.SCENARIO_LIKELINESS_MIN,
          max: SIMPLE_MODE.SCENARIO_LIKELINESS_MAX,
          onChange: (v) => patch({ likeliness: likelinessToSurprise(v) }),
        },
      ],
    },
    {
      kind: 'submenu',
      key: 'sound-detail',
      label: 'Sound detail',
      hint: FOLEY_SOUND_DETAIL_OPTIONS.find((o) => o.value === options.soundDetail)?.label,
      title: FOLEY_SOUND_DETAIL_HINT,
      items: FOLEY_SOUND_DETAIL_OPTIONS.map((o) => ({
        kind: 'radio' as const,
        key: o.value,
        label: o.label,
        title: o.title,
        checked: options.soundDetail === o.value,
        onSelect: () => patch({ soundDetail: o.value }),
      })),
    },
    {
      kind: 'submenu',
      key: 'liveliness',
      label: 'Atmosphere',
      hint: livelinessOption.label,
      title: SCENE_LIVELINESS_HINT,
      items: SCENE_LIVELINESS_OPTIONS.map((o) => ({
        kind: 'radio' as const,
        key: o.value,
        label: o.label,
        title: o.title,
        checked: options.liveliness === o.value,
        onSelect: () => patch({ liveliness: o.value }),
      })),
    },
    ...(typology
      ? ([
          { kind: 'separator', key: 'sep-typology' },
          {
            kind: 'text',
            key: 'space-typology',
            label: SIMPLE_MODE.SPACE_TYPOLOGY_LABEL,
            value: typology.value,
            placeholder: typology.reanalyzeOnSend ? SIMPLE_MODE.REANALYZE_LABEL : SIMPLE_MODE.SPACE_TYPOLOGY_PLACEHOLDER,
            onCommit: typology.onCommit,
          },
        ] as NestedMenuItem[])
      : []),
    ...(options.image
      ? []
      : ([
          { kind: 'separator', key: 'sep-image' },
          { kind: 'action', key: 'image', label: 'Add an image…', onSelect: onAddImage },
        ] as NestedMenuItem[])),
  ];
}
