/** Terms of use (/terms). Operator, contact address and minimum age come from LEGAL in utils/constants.ts. */

import type { Metadata } from 'next';
import Link from 'next/link';
import { DocShell } from '@/components/docs/DocShell';
import { Notice } from '@/components/ui/Notice';
import { LEGAL, STABILITY_NOTICE } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

export const metadata: Metadata = {
  title: 'Terms of use | Sound is blue',
};

export default function TermsPage() {
  return (
    <DocShell>
      <Notice type="warning" message="Draft: not yet reviewed" />
      <h1 className="doc-h1">Terms of use</h1>
      <p className="doc-body doc-lead">
        These terms apply when you create an account on Sound is blue or use the app. Using the app means that you
        accept them.
      </p>

      <h2 className="doc-h2">Who runs the service</h2>
      <p className="doc-body">
        Sound is blue is run by {LEGAL.OPERATOR}. You can reach us at{' '}
        <a href={`mailto:${LEGAL.CONTACT_EMAIL}`}>{LEGAL.CONTACT_EMAIL}</a>.
      </p>

      <h2 className="doc-h2">A research project</h2>
      <p className="doc-body">
        Sound is blue is an academic research project. It is not a commercial service: it is offered free of charge,
        for research and teaching, and nothing is sold through it.
      </p>
      <p className="doc-body">
        Some sounds are generated with Stable Audio, a model by Stability AI, which runs on our own server. We use it
        under the Stability AI Community License, for non-commercial research.{' '}
        <a href={STABILITY_NOTICE.LICENSE_URL} target="_blank" rel="noopener noreferrer">
          {STABILITY_NOTICE.TEXT}
        </a>
        .
      </p>

      <h2 className="doc-h2">Your account</h2>
      <p className="doc-body">
        You must be at least {LEGAL.MINIMUM_AGE} years old to create an account. Keep your login to yourself: you are
        responsible for what is done with your account. We may block an account that breaks these terms.
      </p>

      <h2 className="doc-h2">What you put in</h2>
      <p className="doc-body">
        Your models, sounds and projects stay yours. You give us the right to store and process them only to run the
        app for you. Upload only what you have the right to use. When you share a project with a public link, anyone
        with that link can open it until you revoke the link.
      </p>

      <h2 className="doc-h2">Fair use</h2>
      <p className="doc-body">
        Do not use the app to break the law, to harm others, or to overload the service. Free accounts have limits,
        shown in the app.
      </p>

      <h2 className="doc-h2">The service</h2>
      <p className="doc-body">
        The app is offered as it is, without a guarantee that it is always available or free of errors. Generated
        sounds and acoustic results are estimates: check them before you rely on them.
      </p>

      <h2 className="doc-h2">Ending your account</h2>
      <p className="doc-body">
        You can delete your account at any time. How we handle your data is described in the{' '}
        <Link href={ROUTES.PRIVACY}>privacy notice</Link>.
      </p>

      <h2 className="doc-h2">Changes</h2>
      <p className="doc-body">
        We may change these terms. This page always shows the current version.
      </p>
    </DocShell>
  );
}
