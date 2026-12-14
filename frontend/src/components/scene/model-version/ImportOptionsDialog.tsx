'use client';

/** Dialog that reads the file uploaded last again with other units or another up axis, as a new version. */

import { useState } from 'react';
import { CardSelect } from '@/components/ui/CardSelect';
import { ModalShell } from '@/components/ui/ModalShell';
import { removalNote } from '@/lib/model/model-versions';
import { useModelStore } from '@/store';
import type { ModelReimportRequest } from '@/types';
import { MODEL_IMPORT_OPTIONS } from '@/utils/constants';

/** Select value of "no forced option"; the API takes null. */
const FROM_FILE = '';

/**
 * Usage:
 * ```tsx
 * {dialog === 'importOptions' && <ImportOptionsDialog onClose={close} />}
 * ```
 */
export function ImportOptionsDialog({ onClose }: { onClose: () => void }) {
  const project = useModelStore((s) => s.project);
  const source = useModelStore((s) => s.manifest?.source ?? null);
  const removed = useModelStore((s) => removalNote(s.versions));
  const [units, setUnits] = useState(project?.import_units ?? FROM_FILE);
  const [upAxis, setUpAxis] = useState<string>(project?.import_up_axis ?? FROM_FILE);

  const unitsOnScreen = MODEL_IMPORT_OPTIONS.UNITS.find((option) => option.value === source?.units)?.label.toLowerCase();
  const apply = () => {
    const axis = MODEL_IMPORT_OPTIONS.UP_AXES.find((option) => option.value === upAxis)?.value ?? null;
    const options: ModelReimportRequest = { import_units: units || null, import_up_axis: axis };
    void useModelStore.getState().reimportModel(options);
    onClose();
  };

  return (
    <ModalShell title="Import options" onClose={onClose}>
      <div className="card-stack--md text-xs">
        {source && (
          <p className="mv-muted">
            The version on screen was read in {unitsOnScreen ?? source.units}, with {source.up_axis.toUpperCase()} up.
          </p>
        )}
        <div className="card-field">
          <span className="card-label">Units of the file</span>
          <CardSelect
            value={units}
            onChange={setUnits}
            options={[{ value: FROM_FILE, label: 'As the file says' }, ...MODEL_IMPORT_OPTIONS.UNITS]}
          />
        </div>
        <div className="card-field">
          <span className="card-label">Up axis of the file</span>
          <CardSelect
            value={upAxis}
            onChange={setUpAxis}
            options={[{ value: FROM_FILE, label: 'As the file says' }, ...MODEL_IMPORT_OPTIONS.UP_AXES]}
          />
        </div>
        <p className="mv-muted">
          The file you uploaded last is read again and becomes a new version; the present one stays in the list.
          {removed && ` ${removed}.`} Listeners, free sounds and the camera stay where they are: use “Reset camera view”
          when the size changes. Later uploads to this project are read the same way.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="mv-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="mv-btn mv-btn--primary" onClick={apply}>Create new version</button>
        </div>
      </div>
    </ModalShell>
  );
}
