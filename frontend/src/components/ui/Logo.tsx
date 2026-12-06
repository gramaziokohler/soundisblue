/** The app logo: a flat blue sphere floating above a soft shadow, drawn in CSS-token colours (see `.logo` in globals.css). */

import { LOGO } from '@/utils/constants';

type LogoGround = 'paper' | 'blue';

interface LogoProps {
  /** Rendered width and height in px. */
  size?: number;
  /** `blue`: the mark sits on a solid primary surface, so the sphere is white. */
  ground?: LogoGround;
  /** Accessible name (an `aria-label`, never an SVG `<title>`, which would open a native tooltip); without it the mark is decorative (`aria-hidden`). */
  title?: string;
}

/**
 * Levitates (sphere up, shadow tightens and fades) while an ancestor marked `.logo-host`
 * is hovered or keyboard-focused: pure CSS, no state. Geometry matches `public/assets/logo.svg`.
 */
export function Logo({ size = LOGO.DEFAULT_SIZE, ground = 'paper', title }: LogoProps) {
  return (
    <svg
      className={ground === 'blue' ? 'logo logo--blue' : 'logo'}
      viewBox="0 0 100 100"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <ellipse className="logo__shadow" cx="50" cy="92" rx="24" ry="3.6" />
      <circle className="logo__sphere" cx="50" cy="44" r="34" />
    </svg>
  );
}
