'use client';

/** "Import project file" control of the projects dialog: a dashed button over a hidden file input. */

import { useRef } from 'react';
import { DashedAddButton } from '@/components/ui/DashedAddButton';
import { selectIsUploading, useModelStore } from '@/store';
import { LOCAL_PROJECT } from '@/utils/constants';

export function ProjectImportButton({ onImport }: { onImport: (file: File) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isUploading = useModelStore(selectIsUploading); // one upload at a time

  return (
    <>
      <DashedAddButton
        label="Import project file"
        title={isUploading ? 'Wait for the running upload' : `Import a ${LOCAL_PROJECT.FILE_EXTENSION} file as a new project`}
        disabled={isUploading}
        onClick={() => inputRef.current?.click()}
      />
      <input
        ref={inputRef}
        type="file"
        accept={LOCAL_PROJECT.FILE_EXTENSION}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // the same file can be chosen again
          if (file) onImport(file);
        }}
      />
    </>
  );
}
