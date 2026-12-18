# Design system bundle

The design system "Sound is blue" (<https://claude.ai/artifact/SsqP6rWAq2PpFcry8aEucf>) shows the app's own
components in its group "App components". They come from three files built here from the current code:

| File | What |
| --- | --- |
| `bundle.js` | One script that assigns `window.SoundIsBlue`: the components of `entry.tsx` and its `demos` |
| `bundle.css` | The app's compiled stylesheet without the token declarations, then `preview-additions.css` |
| `index.d.ts` | The components' props, as documentation |

## Rebuild

1. Read `project/tokens.json` from the design system into a local file (an agent: the artifact `read_file` tool).
2. From `frontend/`: `node design-system/build.mjs <that tokens.json>`. It writes `design-system/out/` (gitignored).
3. Save the three files to the design system as `project/components/bundle.js`, `bundle.css` and `index.d.ts`,
   and set `lastChange` in `project/design-system.json`.

The build prints the CSS variables that are neither tokens nor declared in the stylesheet. Those set inline by
a component (`--card-color`, `--slider-fill`, `--notice-color`, …) are expected; a colour or size there means
a token is missing from the design system's `tokens.json`.

## What differs from the app

- **Tokens:** the declarations of the tokens are removed from the stylesheet, so the design system's own values
  apply (and its theme switch works).
- **Stores:** `@/store` is replaced by a stand-in that reads as an empty, editable app in light theme. A component
  that needs real store data to render is not suited to the bundle.
- **React:** the design system runs React 18 from a global; the app uses React 19. `react/jsx-runtime` is shimmed
  over `createElement`. A component that relies on a React 19 only feature will not run there.

## Files

- `entry.tsx`: what the bundle exports, and the demos the previews mount (`window.SoundIsBlue.demos.<Name>`).
  It is type-checked with the app, so a changed prop shows up in `tsc`. A demo can also break without a type
  error when a component changes what it renders: look at the previews after a rebuild.
- `preview-additions.css`: styles of the design system's drawn previews (`.pv-*`, `.sib-*`). Not app code.
- `build.mjs`: the build. Vite and Tailwind come from the app's own `node_modules`; nothing is installed.
