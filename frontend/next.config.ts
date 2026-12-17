import type { NextConfig } from "next";
import { resolve } from "path";
import { loadEnvConfig } from "@next/env";
import { LEGACY_APP_REDIRECTS, PRIVATE_PAGE_HEADERS } from "./src/utils/routes";

const projectDir = process.cwd();
// The repo-root .env.local. @next/env must stay a different version from the one inside `next`: with the same
// version both share one module, whose cache makes this call return without reading the root files.
loadEnvConfig(resolve(projectDir, ".."));

// Who may embed the public share page (/share/<id>) in an iframe. CSP
// `frame-ancestors` syntax, e.g. "'self' https://example.com"; default: anyone.
const SHARE_FRAME_ANCESTORS = process.env.SHARE_FRAME_ANCESTORS || '*';

// Sent with every page, the share view included.
const COMMON_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

// Every page but the share view: only this site may frame it, and features the app never uses are off.
// The microphone stays allowed (it lists the audio outputs) and so do speaker selection and autoplay.
const APP_HEADERS = [
  ...COMMON_HEADERS,
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), speaker-selection=(self)',
  },
];

const nextConfig: NextConfig = {
  /* config options here */
  async headers() {
    return [
      {
        // Everything except /share and /share/…
        source: '/((?!share(?:/|$)).*)',
        headers: APP_HEADERS,
      },
      {
        source: '/share/:path*',
        headers: [
          ...COMMON_HEADERS,
          { key: 'Content-Security-Policy', value: `frame-ancestors ${SHARE_FRAME_ANCESTORS}` },
        ],
      },
      // /app, /account, /admin: no-store, so Back after a sign-out never shows the previous user's page.
      ...PRIVATE_PAGE_HEADERS,
    ];
  },
  async redirects() {
    return LEGACY_APP_REDIRECTS;
  },
  transpilePackages: ['@speckle/viewer', '@speckle/shared'],
  turbopack: {
    resolveExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
    resolveAlias: {
      '#lodash': 'lodash-es',
    },
  },
};

export default nextConfig;
