'use client';

/** The loop of a doc entry or parameter: a silent clip over its poster, the poster alone under reduced motion. */

import { useEffect, useRef } from 'react';

interface DocFigureProps {
  /** Silent looping clip (file URL). */
  loop?: string;
  /** Still frame of the loop. */
  poster?: string;
  /** One line under the figure (the page's hero only). */
  caption?: string;
  /** `small`: the loop of a parameter row. */
  size?: 'hero' | 'small';
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Renders nothing when there is neither a loop nor a poster: no placeholder is drawn. */
export function DocFigure({ loop, poster, caption, size = 'hero' }: DocFigureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // The clip starts only when motion is welcome; otherwise the poster stays.
  useEffect(() => {
    if (!loop || window.matchMedia(REDUCED_MOTION_QUERY).matches) return;
    void videoRef.current?.play();
  }, [loop]);

  if (!loop && !poster) return null;
  return (
    <figure className={`doc-fig doc-fig--${size}`}>
      <div className="doc-fig__frame">
        {loop ? (
          <video ref={videoRef} className="doc-fig__media" src={loop} poster={poster} loop muted playsInline preload="metadata" aria-hidden="true" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- a still from the doc content, not a bundled asset
          <img className="doc-fig__media" src={poster} alt="" />
        )}
      </div>
      {caption && size === 'hero' && <figcaption className="doc-small doc-fig__caption">{caption}</figcaption>}
    </figure>
  );
}
