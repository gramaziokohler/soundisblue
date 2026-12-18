/* Entry of the design system's component bundle: the app's own UI components plus small demos for the previews. */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Headphones, Info, Layers, Play, Plus, Redo2, Search, Settings, Share2, Square, Undo2, Volume2, Waves } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { BarButton } from '@/components/ui/BarButton';
import { Card, CardButton } from '@/components/ui/Card';
import { CardChipGroup } from '@/components/ui/CardChipGroup';
import { CardSelect } from '@/components/ui/CardSelect';
import { Checkbox } from '@/components/ui/Checkbox';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { DashedAddButton } from '@/components/ui/DashedAddButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { GenerateButton } from '@/components/ui/GenerateButton';
import { HoverTip } from '@/components/ui/HoverTip';
import { IconButton } from '@/components/ui/IconButton';
import { InfoPopover } from '@/components/ui/InfoPopover';
import { MeterBar } from '@/components/ui/MeterBar';
import { Notice } from '@/components/ui/Notice';
import { NumberField } from '@/components/ui/NumberField';
import { OptionToggle } from '@/components/ui/OptionToggle';
import { PositionWidget } from '@/components/ui/PositionWidget';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ProgressLanes } from '@/components/ui/ProgressLanes';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { SearchBar } from '@/components/ui/SearchBar';
import { ShortcutKeys } from '@/components/ui/ShortcutKeys';
import { Sparkline } from '@/components/ui/Sparkline';
import { Spinner } from '@/components/ui/Spinner';
import { ToggleField } from '@/components/ui/ToggleField';
import { VariantsBar } from '@/components/ui/VariantsBar';

export {
  Badge, BarButton, Card, CardButton, CardChipGroup, CardSelect, Checkbox, CollapsibleGroup, DashedAddButton,
  EmptyState, GenerateButton, HoverTip, IconButton, InfoPopover, MeterBar, Notice, NumberField, OptionToggle,
  PositionWidget, ProgressBar, ProgressLanes, RangeSlider, SearchBar, ShortcutKeys, Sparkline, Spinner,
  ToggleField, VariantsBar,
};

export const icons = { Headphones, Info, Layers, Play, Plus, Redo2, Search, Settings, Share2, Square, Undo2, Volume2, Waves };

/* ------------------------------------------------------------------ demos (run by the previews) */

const Label = ({ children }: { children: ReactNode }) => <span className="pv-label">{children}</span>;

/** A fake run: progress from 0 to 100 over `durationMs`, then done. */
function useFakeRun(durationMs = 2200) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (timer.current) window.clearInterval(timer.current);
    setRunning(false);
    setProgress(0);
  };
  const run = async () => {
    setRunning(true);
    setDone(false);
    setProgress(0);
    const start = Date.now();
    timer.current = window.setInterval(() => {
      const p = Math.min(100, ((Date.now() - start) / durationMs) * 100);
      setProgress(p);
      if (p >= 100) {
        if (timer.current) window.clearInterval(timer.current);
        setRunning(false);
        setDone(true);
      }
    }, 80);
  };
  useEffect(() => () => { if (timer.current) window.clearInterval(timer.current); }, []);
  return { running, progress, done, run, stop, reset: () => setDone(false) };
}

/** The demos pass plain objects where the app passes its typed configs: a component taken with loose props. */
type Loose = ComponentType<Record<string, unknown>>;
const loose = (component: unknown) => component as Loose;
const AnyCard = loose(Card);

function Cards() {
  const fake = useFakeRun();
  const [expanded, setExpanded] = useState([true, false]);
  const [name, setName] = useState('Classroom, lesson in progress');
  const [duration, setDuration] = useState(10);
  const [model, setModel] = useState('tangoflux');
  const [variant, setVariant] = useState(0);
  const toggle = (index: number) => setExpanded((list) => list.map((open, i) => (i === index ? !open : open)));
  const settings = (
    <>
      <RangeSlider label="Duration" value={duration} min={1} max={30} step={1} unit="s" precision={0} onChange={setDuration} onBlueBackground={fake.done} />
      <div className="card-field">
        <span className="text-xxs">Model</span>
        <CardSelect value={model} onChange={setModel} options={[{ value: 'tangoflux', label: 'TangoFlux' }, { value: 'audioldm2', label: 'AudioLDM2' }]} />
      </div>
    </>
  );
  return (
    <div className="pv">
      <div className="pv-col" style={{ width: 270 }}>
        <Label>Card, pending to generated (press Generate)</Label>
        <AnyCard
          config={{ type: 'text-to-audio', display_name: name }}
          index={0}
          isExpanded={expanded[0]}
          hasResult={fake.done}
          isRunning={fake.running}
          progress={fake.progress}
          status="Generating"
          error={null}
          onRun={fake.run}
          onCancel={fake.stop}
          actionButtonLabel="Generate sounds"
          actionIsAi
          doneActionLabel="Reset"
          onDoneAction={fake.reset}
          onToggleExpand={toggle}
          onUpdateConfig={(_: number, patch: { display_name?: string }) => patch.display_name && setName(patch.display_name)}
          onRemove={() => {}}
          canRemove={false}
          collapsedInfo="(3 sounds)"
          beforeContent={settings}
          afterContent={settings}
          footerNote="Teacher speaking, chairs moving"
          variants={{ items: [{ key: 'A' }, { key: 'B' }, { key: 'C' }], selectedIndex: variant, onSelect: setVariant, onAdd: () => {} }}
          showVariantsPostGen
          showVariantsPreGen
        />
      </div>
      <div className="pv-col" style={{ width: 270 }}>
        <Label>Generated, collapsed and expanded (click the title)</Label>
        <AnyCard
          config={{ type: 'hybrid', display_name: 'Acoustics, hybrid' }}
          index={1}
          isExpanded={expanded[1]}
          hasResult
          onToggleExpand={toggle}
          onUpdateConfig={() => {}}
          onRemove={() => {}}
          canRemove={false}
          collapsedInfo="T20 1.1 s at 1 kHz"
          afterContent={<RangeSlider label="Crossover" value={355} min={63} max={2000} step={1} unit="Hz" precision={0} onChange={() => {}} onBlueBackground />}
        />
        <Label>Error</Label>
        <AnyCard
          config={{ type: 'pyroomacoustics', display_name: 'Ray tracing' }}
          index={2}
          isExpanded
          hasResult={false}
          error="No receiver is inside the room."
          onToggleExpand={() => {}}
          onUpdateConfig={() => {}}
          onRemove={() => {}}
          canRemove={false}
        />
      </div>
    </div>
  );
}

function Controls() {
  const [scattering, setScattering] = useState(0.35);
  const [position, setPosition] = useState<[number, number, number]>([2.4, 1.15, 1.5]);
  const [kind, setKind] = useState('hybrid');
  const [paths, setPaths] = useState(true);
  const [transition, setTransition] = useState(true);
  const [mode, setMode] = useState('foa');
  const [chips, setChips] = useState(['Gypsum']);
  const [query, setQuery] = useState('');
  const [variant, setVariant] = useState(0);
  const AnyPosition = loose(PositionWidget);
  const AnyChips = loose(CardChipGroup);
  const AnyOptions = loose(OptionToggle);
  return (
    <div className="pv">
      <div className="pv-col card-stack" style={{ width: 230 }}>
        <Label>Range slider, position, select</Label>
        <RangeSlider label="Scattering" value={scattering} min={0} max={1} step={0.01} precision={2} onChange={setScattering} defaultValue={0.15} markers={[{ value: 0.15, label: 'suggested' }]} />
        <AnyPosition position={position} onUpdatePosition={setPosition} label="Position" />
        <CardSelect value={kind} onChange={setKind} options={[{ value: 'hybrid', label: 'Hybrid simulation' }, { value: 'wave', label: 'Wave-based simulation' }, { value: 'ray', label: 'Ray-tracing simulation' }]} />
        <SearchBar value={query} onChange={setQuery} placeholder="Search materials" />
      </div>
      <div className="pv-col card-stack" style={{ width: 230 }}>
        <Label>Toggle, checkbox, options, chips, variants</Label>
        <ToggleField checked={transition} onChange={setTransition} label="Show transition frequency" />
        <div className="pv-row">
          <Checkbox checked={paths} onChange={setPaths} label="Path tracing" />
          <span className="text-xxs">Path tracing</span>
        </div>
        <AnyOptions value={mode} onChange={setMode} options={[{ value: 'mono', label: 'Mono' }, { value: 'foa', label: 'Ambisonic (FOA)' }]} />
        <AnyChips ariaLabel="Category" options={['Gypsum', 'Carpets', 'Wood', 'Porous']} selected={chips} onChange={setChips} />
        <VariantsBar items={[{ key: 'A' }, { key: 'B' }, { key: 'C' }]} selectedIndex={variant} onSelect={setVariant} onAdd={() => {}} />
        <CollapsibleGroup label="Additional settings">
          <RangeSlider label="Guidance scale" value={3.5} min={1} max={10} step={0.5} onChange={() => {}} />
        </CollapsibleGroup>
      </div>
    </div>
  );
}

function Buttons() {
  const fake = useFakeRun(2600);
  const [active, setActive] = useState('layers');
  const AnyGenerate = loose(GenerateButton);
  return (
    <div className="pv">
      <div className="pv-col" style={{ width: 230 }}>
        <Label>Generate button (idle, running, done)</Label>
        <AnyGenerate status={fake.running ? 'generating' : fake.done ? 'done' : 'idle'} progress={fake.progress} statusText="Simulating" label="Run simulation" onGenerate={fake.run} onStop={fake.stop} doneLabel="Run again" onDoneAction={fake.reset} />
        <AnyGenerate status="idle" progress={0} label="Generate sounds" isAi onGenerate={() => {}} />
        <AnyGenerate status="idle" progress={0} label="Run simulation" disabled disabledReason="Add a receiver first" onGenerate={() => {}} />
        <button className="btn-secondary">Re-orchestrate timeline</button>
      </div>
      <div className="pv-col">
        <Label>Bar buttons, add, icon buttons</Label>
        <div className="pv-row">
          <BarButton icon={<Undo2 size={14} />} title="Undo" onClick={() => {}} />
          <BarButton icon={<Redo2 size={14} />} title="Redo" onClick={() => {}} disabled />
          <BarButton icon={<Layers size={14} />} title="Object explorer" label="Explorer" active={active === 'layers'} onClick={() => setActive('layers')} />
          <BarButton icon={<Volume2 size={14} />} title="Volume" badge={3} active={active === 'vol'} onClick={() => setActive('vol')} />
          <BarButton icon={<Play size={14} />} title="Play" label="Play" primary onClick={() => {}} />
        </div>
        <DashedAddButton onClick={() => {}} title="Add a sound" label="Add sound" icon={<Plus size={12} />} />
        <div className="pv-row">
          <IconButton icon={<Square />} label="Stop" onClick={() => {}} />
          <IconButton icon={<Settings />} label="Settings" onClick={() => {}} active />
          <button type="button" className="bubble-chip">Show sounds</button>
          <button type="button" className="bubble-chip"><span aria-hidden="true">+</span>Add sound</button>
        </div>
      </div>
    </div>
  );
}

function Feedback() {
  const AnyLanes = loose(ProgressLanes);
  return (
    <div className="pv">
      <div className="pv-col" style={{ width: 280 }}>
        <Label>Notice</Label>
        <Notice type="warning" message="Results are outdated: the model has a newer version." onDismiss={() => {}} />
        <Notice type="error" message="Simulation failed. No receiver is inside the room." />
        <Notice type="success" message="3 sounds generated." variant="tag" />
        <Label>Progress, lanes</Label>
        <ProgressBar value={0.62} label="Simulation" />
        <AnyLanes lanes={[
          { label: 'S1 → R1–3', text: 'Wave solver · 68 %', fraction: 0.68, state: 'running', elapsedS: 41 },
          { label: 'S2 → R1–3', text: 'Queued', fraction: 0, state: 'queued', elapsedS: null },
        ]} />
      </div>
      <div className="pv-col" style={{ width: 250 }}>
        <Label>Badges</Label>
        <div className="pv-row">
          <Badge>Neutral</Badge>
          <Badge variant="primary">Generated</Badge>
          <Badge variant="success">Ready</Badge>
          <Badge variant="warning">Outdated</Badge>
          <Badge variant="error">Failed</Badge>
        </div>
        <Label>Meter, sparkline</Label>
        <div className="pv-row">
          <MeterBar value={0.35} peak={0.5} level="ok" width={64} />
          <MeterBar value={0.72} peak={0.8} level="warn" width={64} />
          <MeterBar value={0.93} level="crit" width={64} />
          <Sparkline values={[0.2, 0.25, 0.3, 0.28, 0.4, 0.55, 0.5, 0.62, 0.7, 0.66, 0.72, 0.8]} length={12} width={48} height={12} level="warn" />
        </div>
        <Label>Keys, spinner, info, empty</Label>
        <div className="pv-row">
          <ShortcutKeys keys="Ctrl+Z" altKeys="Ctrl+Shift+Z" />
          <Spinner />
          <InfoPopover title="Hybrid simulation" text="Wave solver below the crossover frequency, rays above it." />
        </div>
        <EmptyState message="No sounds yet. Add a sound to start." />
      </div>
    </div>
  );
}

export const demos = { Buttons, Cards, Controls, Feedback };
