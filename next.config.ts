import type { NextConfig } from "next";

// ---- Security headers ------------------------------------------------------
// The whole client is same-origin (API on /api, fonts self-hosted by
// next/font, no external scripts/images), so the CSP can be tight. In dev,
// Turbopack HMR needs eval + a websocket, so those are allowed only there.
const isDev = process.env.NODE_ENV !== "production";

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "manifest-src 'self'",
  "worker-src 'self' blob:",
].join("; ");

// Applied to every response. This is a private, single-operator tool that
// serves scraped company/court data, so: no framing (clickjacking), no MIME
// sniffing, a tight referrer policy, no powerful browser features, and a
// noindex tag so it never lands in a search index if ever exposed.
const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), display-capture=(), clipboard-read=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // nothing outside this origin may embed or read our responses (images, PDFs, JSON)
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  // a separate agent cluster for this origin (another localhost app cannot share a process-level side channel with it)
  { key: "Origin-Agent-Cluster", value: "?1" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

// Next 16.3+ appends its own block to AGENTS.md on every `next dev` (and dirties the tree the in-app updater checks).
// This repo maintains AGENTS.md itself; the option is typed only in the newer Next, hence the widening.
const nextConfig: NextConfig & { agentRules?: boolean } = {
  output: "standalone",
  // the local captcha reader loads this native module (lib/captcha-ocr); it must stay outside the bundle
  serverExternalPackages: ["onnxruntime-node"],
  // the app uses no next/image: nothing to optimise, nothing to expose (src/proxy.ts also answers 404 for /_next/image)
  images: { unoptimized: true },
  poweredByHeader: false,
  agentRules: false,
  // Security headers on all routes; API responses additionally never cache
  // (they carry sensitive scraped data that must not sit in a shared cache).
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, private" },
          { key: "Pragma", value: "no-cache" },
        ],
      },
    ];
  },
  // P0 (rebuild blueprint): type errors are NO LONGER suppressed. The build now
  // enforces types so upstream-shape drift and loose API typing surface at build
  // time instead of shipping silent bad data. Run `bun run typecheck` to see the
  // current backlog. If a deploy is genuinely blocked mid-migration, fix the
  // offending file — do not re-enable ignoreBuildErrors.
  typescript: {
    ignoreBuildErrors: false,
  },
  // reactStrictMode: false — still disabled. Re-enable only AFTER the data layer
  // adds request de-duplication / in-flight coalescing (blueprint P4), so strict
  // mode's double-invoke doesn't double real upstream scrapes. Tracked, not forgotten.
  reactStrictMode: false,
  // the page asks these every few seconds to watch a running job or to show that it is open: one line each, all day, buried the lines that matter in the log
  logging: { incomingRequests: { ignore: [/^\/api\/(public-orders\/(filter-search|download-job|download-schedule)|presence|settings\/health)(\?|$)/] } },
  // Dev-only: the Next.js dev indicator defaults to bottom-left, directly on top
  // of the sidebar theme-toggle button (.side-foot), which makes that button
  // unclickable while running `bun run dev`. Move it out of the way. No effect on
  // the production standalone build.
  devIndicators: {
    position: "bottom-right",
  },
  // Next buffers a request body for the proxy (src/proxy.ts) and, by default, cuts it at 10 MB WITHOUT an error: «Request body
  // exceeded 10MB … Only the first 10MB will be available». The order-import routes then stored the first 10 MB of a 25 MB PDF as
  // if it were the whole file (pentest finding). The cap must be above every route's own limit (import: 100 MB, import-har:
  // 256 MB), so that a too-big body is refused by the route with a clear 413 and a smaller one arrives whole.
  experimental: {
    proxyClientMaxBodySize: "300mb",
  },
  // The document engine reads the .docx templates from the filesystem at
  // request time. Trace them into the standalone build so the route can find
  // them in production (dev reads straight from the project tree).
  outputFileTracingIncludes: {
    // the local captcha reader's model (read by lib/captcha-ocr from models/captcha) and the Rust modules (read by lib/native/load from native/dist); every route that can ask for a captcha token or open the orders needs them
    "/api/**/*": ["./models/captcha/*.onnx", "./native/dist/*.wasm"],
    "/api/documents/generate": ["./src/lib/documents/templates/*.docx"],
    "/api/documents/generate-bulk": ["./src/lib/documents/templates/*.docx"],
    "/api/pretenzia/generate": [
      "./src/lib/documents/templates/pretenzia.docx",
      "./src/lib/documents/templates/talabnoma-uz.docx",
    ],
  },
};

export default nextConfig;
