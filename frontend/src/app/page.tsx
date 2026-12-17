/**
 * Public landing page (/): what the app does, the way in, and an optional demo share. Static; the app itself is
 * at /app. Old app links (`/?project=…`) are redirected there by `next.config.ts`. Never loads Clerk.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { StartLink } from '@/components/landing/StartLink';
import { Logo } from '@/components/ui/Logo';
import { APP_BRAND, SHARE_VIEW } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

export const metadata: Metadata = {
  title: 'Sound is blue',
  description: 'Add the sounds of everyday use to an architectural model, then listen to it in spatial audio.',
};

/** A public share shown as a live demo; nothing is shown when it is not set. */
const DEMO_SHARE_ID = process.env.NEXT_PUBLIC_DEMO_SHARE_ID;

const STEPS = [
  {
    title: 'Describe what happens',
    text: 'Say how the space is used. The app writes a scenario and generates the sounds that go with it.',
  },
  {
    title: 'Place the sounds',
    text: 'Each sound sits where it happens in the room. With a full account you can also upload your own 3D model.',
  },
  {
    title: 'Listen',
    text: 'Put on headphones and walk through the scene. Full accounts can also simulate how the room shapes the sound.',
  },
] as const;

export default function LandingPage() {
  return (
    <div className="public-page">
      <header className="public-header">
        <Link href={ROUTES.HOME} className="doc-brand logo-host" aria-label={APP_BRAND}>
          <Logo size={24} />
          <span>{APP_BRAND}</span>
        </Link>
        <nav className="public-header__nav" aria-label="Main">
          <Link href={ROUTES.DOCS}>Docs</Link>
          <a href={ROUTES.LOGIN}>Sign in</a>
        </nav>
      </header>

      <main className="landing">
        <section className="landing__intro">
          <h1 className="landing__title">The sound of a space, before it is built.</h1>
          <p className="landing__lead">
            {APP_BRAND} fills an architectural model with the sounds of how it is used, and lets you listen to the
            result in spatial audio.
          </p>
          <div className="landing__actions">
            <StartLink className="landing__cta landing__cta--primary" />
            <a className="landing__cta" href={ROUTES.LOGIN}>
              Sign in
            </a>
          </div>
        </section>

        {DEMO_SHARE_ID && (
          <section className="landing__demo" aria-label="Demo">
            <iframe
              className="landing__demo-frame"
              src={`${SHARE_VIEW.ROUTE_PREFIX}/${encodeURIComponent(DEMO_SHARE_ID)}`}
              title="A shared soundscape"
              loading="lazy"
              allow="autoplay; fullscreen"
            />
          </section>
        )}

        <ol className="landing__steps">
          {STEPS.map((step) => (
            <li key={step.title} className="landing__step">
              <h2 className="landing__step-title">{step.title}</h2>
              <p className="landing__step-text">{step.text}</p>
            </li>
          ))}
        </ol>
      </main>

      <footer className="public-footer">
        <Link href={ROUTES.TERMS}>Terms</Link>
        <Link href={ROUTES.PRIVACY}>Privacy</Link>
        <Link href={ROUTES.DOCS}>Docs</Link>
      </footer>
    </div>
  );
}
