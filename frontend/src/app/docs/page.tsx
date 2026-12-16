/** Doc site index (/docs): the simulation types, each with the line that says when to choose it. */

import type { Metadata } from 'next';
import Link from 'next/link';
import { DocShell } from '@/components/docs/DocShell';
import { StabilityNotice } from '@/components/ui/StabilityNotice';
import { DOC_ENTRIES, docHref } from '@/content/docs';

export const metadata: Metadata = {
  title: 'Simulation types | Sound is blue docs',
  description: 'When to choose each acoustic simulation, and what each of its parameters does.',
};

export default function DocsIndexPage() {
  return (
    <DocShell>
      <nav className="doc-crumb" aria-label="Breadcrumb">Docs / Acoustics</nav>
      <h1 className="doc-h1">Simulation types</h1>
      <p className="doc-body doc-lead">Choose the simulation that fits your question, then read what its parameters do.</p>
      <ul className="doc-index">
        {DOC_ENTRIES.map((entry) => (
          <li key={entry.id}>
            <Link href={docHref(entry)} className="doc-index__link">
              <span className="doc-index__title">{entry.title}</span>
              <span className="doc-small doc-index__summary">{entry.summary}</span>
            </Link>
          </li>
        ))}
      </ul>
      <StabilityNotice className="doc-small" />
    </DocShell>
  );
}
