// Builds the component bundle of the design system "Sound is blue" from the app's own code.
//
//   node design-system/build.mjs <path to the design system's tokens.json>     (run from frontend/)
//
// Writes design-system/out/: bundle.js (one script assigning window.SoundIsBlue), bundle.css (the app's
// compiled stylesheet without the token declarations, plus preview-additions.css) and index.d.ts (the
// components' props, as documentation). See README.md beside this file.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, '..');
const src = resolve(frontend, 'src');
const out = resolve(here, 'out');
const slash = (p) => p.replace(/\\/g, '/');

const tokensPath = process.argv[2];
if (!tokensPath || !existsSync(tokensPath)) {
  console.error('Usage: node design-system/build.mjs <tokens.json of the design system>');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
process.chdir(frontend);

const NAMESPACE = 'SoundIsBlue';
/** Components the design system lists as cards of their own (the bundle's manifest line). */
const MANIFEST_COMPONENTS = ['Card', 'GenerateButton'];
/** Files whose exported interfaces and types make up index.d.ts. */
const TYPE_SOURCES = [
  'types/card.ts',
  ...['Card', 'GenerateButton', 'RangeSlider', 'NumberField', 'PositionWidget', 'CardSelect', 'Checkbox', 'ToggleField',
    'OptionToggle', 'CardChipGroup', 'VariantsBar', 'CollapsibleGroup', 'SearchBar', 'DashedAddButton', 'Notice', 'Badge',
    'BarButton', 'IconButton', 'HoverTip', 'MeterBar', 'Sparkline', 'ProgressBar', 'ProgressLanes', 'ShortcutKeys',
    'Spinner', 'InfoPopover', 'EmptyState'].map((name) => `components/ui/${name}.tsx`),
];
const FONT_IMPORT = '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap");';

const require = createRequire(resolve(frontend, 'package.json'));
let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: frontend }).toString().trim(); } catch { /* not a checkout */ }

/* ------------------------------------------------------------------ bundle.js */

// pnpm does not hoist vite: take the copy vitest depends on.
const viaVitest = createRequire(require.resolve('vitest/package.json'));
const { build } = await import(pathToFileURL(viaVitest.resolve('vite')).href);

const STORE_ID = '\0ds-store-stub';
const JSX_ID = '\0ds-jsx-runtime';

/** Named (value) imports a file takes from the store barrel or a store file. */
function namesFromStore(code) {
  const names = [];
  const re = /import\s*(type\s*)?\{([^}]*)\}\s*from\s*['"]@\/store(?:\/[^'"]*)?['"]/g;
  let m;
  while ((m = re.exec(code))) {
    if (m[1]) continue;
    for (const raw of m[2].split(',')) {
      const part = raw.trim();
      if (part && !part.startsWith('type ')) names.push(part.split(/\s+as\s+/)[0].trim());
    }
  }
  return names;
}

// The store stand-in is loaded once, before the import graph is known: give it every name any file takes.
const storeNames = new Set();
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) namesFromStore(readFileSync(full, 'utf8')).forEach((n) => storeNames.add(n));
  }
})(src);
const storeImporters = [];

const stubs = {
  name: 'ds-stubs',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') return JSX_ID;
    if (id === '@/store' || id.startsWith('@/store/')) {
      if (importer && !importer.startsWith('\0')) storeImporters.push(slash(importer).replace(`${slash(src)}/`, ''));
      return STORE_ID;
    }
    return null;
  },
  load(id) {
    if (id === JSX_ID) {
      // The design system runs React 18 from a global: the automatic JSX runtime over createElement.
      return `
        import React from 'react';
        export const Fragment = React.Fragment;
        function make(type, props, key) {
          const { children, ...rest } = props || {};
          if (key !== undefined) rest.key = key;
          if (children === undefined) return React.createElement(type, rest);
          return Array.isArray(children) ? React.createElement(type, rest, ...children) : React.createElement(type, rest, children);
        }
        export const jsx = make;
        export const jsxs = make;
        export const jsxDEV = make;
      `;
    }
    if (id === STORE_ID) {
      // A stand-in for the app's stores: every store reads as an empty, editable app in light theme.
      const lines = [
        `const noop = () => {};`,
        `const STATE = { isShareView: false, uiMode: 'expert', colorTheme: 'light', notifications: [], errors: [] };`,
        `const state = new Proxy(STATE, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' && /^(set|toggle|handle|add|remove|clear|open|close|notify|trigger|request|push|dismiss|reset|update|select|start|stop)/.test(k) ? noop : undefined)) });`,
        `function makeStore() { const hook = (selector) => (selector ? selector(state) : state); hook.getState = () => state; hook.setState = noop; hook.subscribe = () => noop; return hook; }`,
      ];
      for (const name of [...storeNames].sort()) {
        if (/^use[A-Z]/.test(name)) lines.push(`export const ${name} = makeStore();`);
        else if (/^select[A-Z]/.test(name)) lines.push(`export const ${name} = () => undefined;`);
        else lines.push(`export const ${name} = noop;`);
      }
      return lines.join('\n');
    }
    return null;
  },
};

const result = await build({
  configFile: false,
  root: frontend,
  logLevel: 'error',
  plugins: [stubs],
  resolve: { alias: [{ find: /^@\/(?!store(\/|$))/, replacement: `${slash(src)}/` }] },
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_BASE_URL': '""' },
  oxc: { jsx: { runtime: 'automatic' } },
  build: {
    write: false,
    minify: true,
    target: 'es2020',
    lib: { entry: resolve(here, 'entry.tsx'), formats: ['iife'], name: NAMESPACE, fileName: () => 'bundle.js' },
    rollupOptions: {
      external: ['react', 'react-dom', 'react-dom/client'],
      output: { globals: { react: 'React', 'react-dom': 'ReactDOM', 'react-dom/client': 'ReactDOM' } },
      onwarn(warning, warn) { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning); },
    },
  },
});
const chunk = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output).find((o) => o.type === 'chunk');
if (chunk.code.includes('</script') || chunk.code.includes('<!--')) throw new Error('bundle.js holds a literal </script or <!--');
const manifest = { format: 4, namespace: NAMESPACE, components: MANIFEST_COMPONENTS.map((name) => ({ name })) };
writeFileSync(resolve(out, 'bundle.js'), `/* @ds-bundle: ${JSON.stringify(manifest)} */\n${chunk.code}`);
console.log(`bundle.js    ${chunk.code.length} chars; store stand-in used by: ${[...new Set(storeImporters)].join(', ') || 'nothing'}`);

/* ------------------------------------------------------------------ bundle.css */

const tailwind = require('@tailwindcss/postcss');
const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');

const tokens = JSON.parse(readFileSync(tokensPath, 'utf8'));
const tokenProps = new Set();
for (const family of Object.values(tokens)) {
  if (family && Array.isArray(family.tokens)) family.tokens.forEach((t) => tokenProps.add(`--${t.name}`));
}

const globals = resolve(src, 'app/globals.css');
const compiled = await postcss([tailwind()]).process(readFileSync(globals, 'utf8'), { from: globals });
const root = postcss.parse(compiled.css);

/** `:root`, `html[data-theme="dark"]`, `:root:not([data-theme="light"])`: a rule that themes the document root. */
const themesRoot = (selector) => {
  const s = selector.trim();
  return /^(:root|html)(\b|\[|:)/.test(s) && !/\s/.test(s.replace(/\[[^\]]*\]/g, ''));
};
let removed = 0;
root.each((node) => {
  if (node.type === 'atrule' && node.name === 'media' && /prefers-color-scheme/.test(node.params)) {
    // The design system switches themes itself: a block that only themes the root goes whole.
    if (node.nodes.every((child) => child.type === 'rule' && child.selectors.every(themesRoot))) node.remove();
    return;
  }
  if (node.type === 'rule' && node.selectors.every(themesRoot)) {
    // The design system's tokens apply: its own declarations replace the app's.
    node.walkDecls((decl) => { if (tokenProps.has(decl.prop)) { decl.remove(); removed += 1; } });
    if (node.nodes.length === 0) node.remove();
  }
});
// The app gets its fonts from next/font; here they are the hosted faces.
root.append(postcss.parse(':root {\n  --font-inter: Inter, system-ui, sans-serif;\n  --font-jetbrains-mono: "JetBrains Mono", ui-monospace, monospace;\n}\n'));

const additions = readFileSync(resolve(here, 'preview-additions.css'), 'utf8');
const css = `${FONT_IMPORT}\n${root.toString()}\n\n\n${additions}`;
writeFileSync(resolve(out, 'bundle.css'), css);

// Every variable the stylesheet reads must be a token, declared in it, or set inline by a component.
const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
tokenProps.forEach((p) => defined.add(p));
const undefinedVars = [...new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]))]
  .filter((v) => !defined.has(v) && !v.startsWith('--tw-') && !v.startsWith('--default-')).sort();
console.log(`bundle.css   ${css.length} chars; ${removed} token declarations removed`);
console.log(`             set at runtime or missing from the tokens: ${undefinedVars.join(', ') || 'none'}`);

/* ------------------------------------------------------------------ index.d.ts */

const declarations = [
  `// Sound is blue: props of the app components in components/bundle.js (window.${NAMESPACE}).`,
  `// Generated from gramaziokohler/soundisblue@${commit} (frontend/src). Types are documentation: the bundle is plain JavaScript.`,
  '',
];
const seen = new Set();
for (const file of TYPE_SOURCES) {
  const path = resolve(src, file);
  if (!existsSync(path)) { console.warn(`index.d.ts: ${file} is gone, skipped`); continue; }
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const blocks = [];
  const re = /^(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n)?export (interface|type) (\w+)/gm;
  let m;
  while ((m = re.exec(text))) {
    if (seen.has(m[2])) continue;
    let j = m.index + m[0].length;
    let depth = 0;
    let opened = false;
    for (; j < text.length; j++) {
      const c = text[j];
      if ('{(['.includes(c)) { depth += 1; opened = true; } else if ('})]'.includes(c)) depth -= 1;
      if (m[1] === 'interface' ? opened && depth === 0 : c === ';' && depth === 0) { j += 1; break; }
    }
    seen.add(m[2]);
    blocks.push(`${text.slice(m.index, j)}\n`);
  }
  if (blocks.length) declarations.push(`// ── ${file}`, ...blocks);
}
writeFileSync(resolve(out, 'index.d.ts'), declarations.join('\n'));
console.log(`index.d.ts   ${seen.size} declarations`);
console.log(`\nWritten to ${slash(out)} from ${commit}. Save the three files to the design system as project/components/<name>.`);
