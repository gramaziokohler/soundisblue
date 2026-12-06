/**
 * Content of the doc site (`app/docs`, entries in `content/docs`). One entry per acoustic simulation
 * type, one parameter per control: the same entries feed the doc pages and the in-app help cards.
 */

import type { AcousticSimulationMode } from './acoustics';

/** One parameter of a simulation type. Its default and range are read from the app's constants, never copied here. */
export interface DocParam {
  /** The settings key (`n_rays`); also the anchor on the page (`#n_rays`). */
  key: string;
  /** The label of the control in the app, as written there. */
  label: string;
  /** One sentence, 90 characters at most, written as when to choose it. */
  summary: string;
  /** Longer explanation, one short paragraph. */
  body?: string;
  /** Unit shown after the default (`Hz`, `mm`). */
  unit?: string;
  /** Advanced parameter: folded under one disclosure on the page. */
  hidden?: boolean;
  /** Silent looping clip (file URL, in `public/assets/loops/`), 4 to 6 s, first frame equal to last. */
  loop?: string;
  /** Still frame of the loop. */
  poster?: string;
}

/** One simulation type: a doc page, and the help card of its option in the app. */
export interface DocEntry {
  /** `simulation.ray-tracing`; its parameters are `simulation.ray-tracing.<key>`. */
  id: string;
  /** URL segment: `/docs/<slug>`. */
  slug: string;
  /** The card type this entry documents. */
  mode: AcousticSimulationMode;
  /** The name of the type, as the app shows it. */
  title: string;
  /** 90 characters at most, written as when to choose it. */
  summary: string;
  /** One sentence under the title. */
  lead: string;
  /** One line: what to use it for. */
  useFor: string;
  /** One line: what it does not suit. */
  notFor: string;
  /** One to three short paragraphs. */
  body?: string[];
  /** Silent looping clip (file URL), 4 to 6 s, 960 x 540. Files go in `public/assets/loops/` so the share view can load them. */
  loop?: string;
  /** Still frame of the loop: poster while it loads, print, and the only image under reduced motion. */
  poster?: string;
  /** One line under the figure: what the loop shows. */
  caption?: string;
  params: DocParam[];
}
