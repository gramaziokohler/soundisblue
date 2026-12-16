'use client';

/** Storage and projects of the account page: the storage use with the app's storage dialog, and the projects list. */

import { useEffect, useState } from 'react';
import { ProjectBrowser } from '@/components/scene/ProjectBrowser';
import { StorageDialog } from '@/components/scene/StorageDialog';
import { SiteSection } from '@/components/account/SitePageShell';
import { Notice } from '@/components/ui/Notice';
import { usageLevel } from '@/lib/project/storage-selection';
import { useStorageStore } from '@/store';
import { ACCOUNT_PAGE } from '@/utils/constants';
import { formatUsage } from '@/utils/formatBytes';
import { projectUrl } from '@/utils/routes';

/** No project is open on this page: nothing to save before an export, no upload to go on with. */
const noSave = async (): Promise<number | null> => null;
const nothing = () => undefined;

/**
 * Usage:
 * ```tsx
 * <AccountStorage />
 * ```
 */
export function AccountStorage() {
  const usage = useStorageStore((s) => s.usage);
  const loadError = useStorageStore((s) => s.loadError);
  const [managing, setManaging] = useState(false);

  useEffect(() => {
    void useStorageStore.getState().load();
  }, []);

  return (
    <>
      <SiteSection title={ACCOUNT_PAGE.SECTION_STORAGE}>
        {usage && (
          <p className="doc-body" data-level={usageLevel(usage)}>
            {formatUsage(usage.used_bytes, usage.limit_bytes)}
          </p>
        )}
        {loadError && <Notice type="error" message={ACCOUNT_PAGE.STORAGE_FAILED} />}
        <button type="button" className="btn-secondary site-page__button" onClick={() => setManaging(true)}>
          {ACCOUNT_PAGE.STORAGE_MANAGE}
        </button>
        {managing && (
          <StorageDialog
            onClose={() => setManaging(false)}
            onContinueUpload={async () => undefined}
            onOpenProjectDeleted={nothing}
          />
        )}
      </SiteSection>

      <SiteSection title={ACCOUNT_PAGE.SECTION_PROJECTS}>
        <p className="doc-body">{ACCOUNT_PAGE.PROJECTS_TEXT}</p>
        <ProjectBrowser
          flushSave={noSave}
          onOpen={(project) => window.location.assign(projectUrl(project.project_id))}
          onOpenProjectDeleted={nothing}
        />
      </SiteSection>
    </>
  );
}
