/** Doc page of one simulation type (/docs/<slug>): the entry's lead, loop, use for / not for and its parameters. */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DocFigure } from '@/components/docs/DocFigure';
import { DocShell } from '@/components/docs/DocShell';
import { DOC_ENTRIES, docParamId, findDocBySlug } from '@/content/docs';
import { docParamDefaults } from '@/content/docs/defaults';
import type { DocEntry, DocParam } from '@/types/docs';
import { ROUTES } from '@/utils/routes';

interface DocPageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return DOC_ENTRIES.map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({ params }: DocPageProps): Promise<Metadata> {
  const { slug } = await params;
  const entry = findDocBySlug(slug);
  if (!entry) return {};
  return { title: `${entry.title} | Sound is blue docs`, description: entry.summary };
}

/** `default 500 Hz`: the default of the control as the app defines it, when it has one. */
function defaultText(entry: DocEntry, param: DocParam): string | null {
  const value = docParamDefaults[docParamId(entry, param.key)];
  if (value === undefined) return null;
  return `default ${value}${param.unit ? ` ${param.unit}` : ''}`;
}

function ParamRow({ entry, param }: { entry: DocEntry; param: DocParam }) {
  const defaultLabel = defaultText(entry, param);
  const hasMedia = Boolean(param.loop || param.poster);
  return (
    <div id={param.key} className={`doc-param${hasMedia ? ' doc-param--media' : ''}`}>
      {hasMedia && <DocFigure loop={param.loop} poster={param.poster} size="small" />}
      <div>
        <span className="doc-param__name">{param.label}</span>
        <span className="doc-param__key">{param.key}{defaultLabel && ` · ${defaultLabel}`}</span>
        <p className="doc-small doc-param__text">{param.summary}</p>
        {param.body && <p className="doc-small doc-param__text">{param.body}</p>}
      </div>
    </div>
  );
}

function HiddenParams({ entry, params }: { entry: DocEntry; params: DocParam[] }) {
  return (
    <details className="doc-details">
      <summary>Additional settings</summary>
      <table className="doc-table">
        <tbody>
          {params.map((param) => (
            <tr key={param.key} id={param.key}>
              <td>{param.key}</td>
              <td>{defaultText(entry, param)?.replace(/^default /, '') ?? ''}</td>
              <td className="doc-table__text">
                <b>{param.label}.</b> {param.summary}{param.body && ` ${param.body}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export default async function DocPage({ params }: DocPageProps) {
  const { slug } = await params;
  const entry = findDocBySlug(slug);
  if (!entry) notFound();

  const visible = entry.params.filter((p) => !p.hidden);
  const hidden = entry.params.filter((p) => p.hidden);

  return (
    <DocShell>
      <nav className="doc-crumb" aria-label="Breadcrumb">
        <Link href={ROUTES.DOCS}>Docs</Link> / Acoustics / Simulation types
      </nav>
      <h1 className="doc-h1">{entry.title}</h1>
      <p className="doc-body doc-lead">{entry.lead}</p>
      <DocFigure loop={entry.loop} poster={entry.poster} caption={entry.caption} />
      <div className="doc-use">
        <div>
          <span className="doc-use__label">Use for</span>
          {entry.useFor}
        </div>
        <div>
          <span className="doc-use__label">Not for</span>
          {entry.notFor}
        </div>
      </div>
      {entry.body?.map((paragraph) => <p key={paragraph} className="doc-body">{paragraph}</p>)}
      <h2 className="doc-h2">Parameters</h2>
      {visible.map((param) => <ParamRow key={param.key} entry={entry} param={param} />)}
      {hidden.length > 0 && <HiddenParams entry={entry} params={hidden} />}
    </DocShell>
  );
}
