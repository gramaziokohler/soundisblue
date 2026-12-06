'use client';

/** Sound card configuration UI for text-to-speech generation with the speech prompt, voice and delivery style. */

import type { SoundGenerationConfig } from '@/types';
import { pauseStore, commitStore, globalUndo, globalRedo, useAudioControlsStore, useUIStore } from '@/store';
import { TTS_VOICES, TTS_DEFAULT_VOICE } from '@/utils/constants';
import { useTtsSpeechLines } from '@/hooks/useTtsSpeechLines';
import { CardSelect } from '@/components/ui/CardSelect';
import { HoverTip } from '@/components/ui/HoverTip';
import { ModifiedMark, ModifiedCornerMark, useIsFieldModified } from '@/components/ui/ModifiedMark';
import { Settings2 } from 'lucide-react';
import { TtsStyleField } from './TtsStyleField';

export interface TextToSpeechModeProps {
  config: SoundGenerationConfig;
  index: number;
  onUpdateConfig: (index: number, field: keyof SoundGenerationConfig, value: any) => void;
}

export function TextToSpeechMode({ config, index, onUpdateConfig }: TextToSpeechModeProps) {
  const { onPromptChange } = useTtsSpeechLines(config, index, onUpdateConfig);
  const ttsLanguage = useAudioControlsStore((s) => s.ttsLanguage);
  const openAdvancedSettingsAt = useUIStore((s) => s.openAdvancedSettingsAt);
  const isModified = useIsFieldModified();

  return (
    <div className="card-stack--md">

      <div className="relative">
      <ModifiedCornerMark show={isModified('prompt')} />
      <textarea
        value={config.prompt}
        onChange={(e) => onPromptChange(e.target.value)}
        onFocus={() => pauseStore('soundscape')}
        onBlur={() => setTimeout(() => commitStore('soundscape'), 0)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'z') {
            e.preventDefault();
            commitStore('soundscape');
            globalUndo();
            pauseStore('soundscape');
          }
          if ((e.ctrlKey || e.metaKey) && (e.shiftKey ? e.key === 'z' : e.key === 'y')) {
            e.preventDefault();
            commitStore('soundscape');
            globalRedo();
            pauseStore('soundscape');
          }
        }}
        placeholder="Enter text to speak..."
        className="w-full h-20 p-2 text-xs rounded-lg bg-secondary-lighter text-foreground border border-secondary-light focus:border-primary focus:ring-1 focus:ring-primary outline-none resize-none"
        rows={3}
      />
      </div>

      <div className="flex items-center gap-2">
        <label className="text-xs text-foreground/70 whitespace-nowrap">Voice{isModified('voice_name') && <ModifiedMark />}:</label>
        <CardSelect
          value={config.voice_name || TTS_DEFAULT_VOICE}
          onChange={(v) => onUpdateConfig(index, 'voice_name', v)}
          compact
          className="flex-1"
          options={TTS_VOICES.map((voice) => ({
            value: voice.value,
            label: voice.label,
          }))}
        />
      </div>

      <TtsStyleField
        value={config.voice_style}
        onChange={(v) => onUpdateConfig(index, 'voice_style', v)}
        modified={isModified('voice_style')}
      />

      <div className="flex items-center gap-2">
        <label className="text-xs text-foreground/70 whitespace-nowrap">Language:</label>
        <span className="flex-1 truncate text-xs text-foreground">{ttsLanguage || '—'}</span>
        <HoverTip label="Edit TTS language in settings">
          <button
            type="button"
            onClick={() => openAdvancedSettingsAt('tts-language')}
            className="shrink-0 flex items-center justify-center text-secondary-hover hover:text-foreground transition-colors"
            aria-label="Edit TTS language in settings"
          >
            <Settings2 size={12} />
          </button>
        </HoverTip>
      </div>
    </div>
  );
}
