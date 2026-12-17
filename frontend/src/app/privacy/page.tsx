/** Privacy notice (/privacy). Operator and contact address come from LEGAL in utils/constants.ts. */

import type { Metadata } from 'next';
import Link from 'next/link';
import { DocShell } from '@/components/docs/DocShell';
import { Notice } from '@/components/ui/Notice';
import { LEGAL } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

export const metadata: Metadata = {
  title: 'Privacy notice | Sound is blue',
};

export default function PrivacyPage() {
  return (
    <DocShell>
      <Notice type="warning" message="Draft: not yet reviewed" />
      <h1 className="doc-h1">Privacy notice</h1>
      <p className="doc-body doc-lead">What Sound is blue keeps about you, where it is kept, and for how long.</p>

      <h2 className="doc-h2">Who is responsible</h2>
      <p className="doc-body">
        {LEGAL.OPERATOR}, reachable at <a href={`mailto:${LEGAL.CONTACT_EMAIL}`}>{LEGAL.CONTACT_EMAIL}</a>. Sound is
        blue is an academic, non-commercial research project.
      </p>

      <h2 className="doc-h2">Your login</h2>
      <p className="doc-body">
        Sign-in is handled by Clerk. Clerk holds your login data, such as your email address and your sign-in
        sessions, on servers in the United States. We keep your email address and the identifier Clerk gives your
        account, to link your projects to you.
      </p>
      <p className="doc-body">
        The email address and the message of an access request, and the email address of a person whose account becomes
        a full account, are sent through Resend, an email service in the United States, to deliver these emails.
      </p>

      <h2 className="doc-h2">Your projects</h2>
      <p className="doc-body">
        Your models, sounds, scenes and simulation results are stored on the operator&apos;s server. They are not
        shown to anyone else unless you create a public share link.
      </p>

      <h2 className="doc-h2">Prompts</h2>
      <p className="doc-body">
        The text and reference images you use to describe a scene are sent to Google Gemini, which writes the scenario,
        the sound descriptions and the speech. Full accounts can choose other services instead (OpenAI, Anthropic or
        ElevenLabs), which then receive the same kind of text. The sound models themselves (Stable Audio by Stability
        AI, TangoFlux) run on our own server, so the sound descriptions they work from are not sent to Stability AI.
        All traffic to this site passes through Cloudflare.
      </p>

      <h2 className="doc-h2">Deleting your account</h2>
      <p className="doc-body">
        When you delete your account, your projects and account data are removed from the server. Copies may remain
        in backups for up to 12 months, after which they are overwritten.
      </p>
      <p className="doc-body">
        A coded form of your email address is kept for 12 months to prevent repeated free accounts.
      </p>

      <h2 className="doc-h2">Your rights</h2>
      <p className="doc-body">
        You can ask what we keep about you, ask us to correct or delete it, or export your projects. Write to{' '}
        <a href={`mailto:${LEGAL.CONTACT_EMAIL}`}>{LEGAL.CONTACT_EMAIL}</a>.
      </p>

      <p className="doc-small doc-lead">
        See also the <Link href={ROUTES.TERMS}>terms of use</Link>.
      </p>
    </DocShell>
  );
}
