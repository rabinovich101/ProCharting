import path from "node:path";
import type { NextConfig } from "next";
import nextra from "nextra";

const withNextra = nextra({
  contentDirBasePath: "/docs",
  search: {
    codeblocks: false,
  },
});

const MONOREPO_ROOT = path.join(__dirname, "..", "..");

const nextConfig: NextConfig = {
  serverExternalPackages: ["dejavu-fonts-ttf", "pdfkit"],
  // Ship a self-contained server bundle so the production image carries only the
  // traced runtime instead of a full `node_modules`, and so the VM never has to
  // run `npm ci` to boot a release.
  output: "standalone",
  // File tracing infers its root from the nearest lockfile, which in the image
  // is `app/procharts/package-lock.json`. That would put `packages/*` and the
  // `serverExternalPackages` above outside the trace root and silently drop
  // them from the standalone output. Pin it to the monorepo root for the same
  // reason `turbopack.root` is pinned below.
  outputFileTracingRoot: MONOREPO_ROOT,
  // Turbopack infers its root from the nearest lockfile and can wander outside
  // the repo (there is a stray package-lock.json in $HOME), which breaks the
  // relative imports into `packages/` — e.g. lib/strategy.ts → packages/proscript.
  // Pin it to the monorepo root so resolution is deterministic.
  turbopack: {
    root: MONOREPO_ROOT,
  },
  async rewrites() {
    const supabaseGateway =
      process.env.PROCHARTS_SUPABASE_PROXY_TARGET ?? "http://127.0.0.1:8000";

    return [
      {
        source: "/auth/v1/:path*",
        destination: `${supabaseGateway}/auth/v1/:path*`,
      },
      {
        source: "/rest/v1/:path*",
        destination: `${supabaseGateway}/rest/v1/:path*`,
      },
      {
        source: "/storage/v1/:path*",
        destination: `${supabaseGateway}/storage/v1/:path*`,
      },
      {
        source: "/functions/v1/:path*",
        destination: `${supabaseGateway}/functions/v1/:path*`,
      },
      {
        source: "/realtime/v1/:path*",
        destination: `${supabaseGateway}/realtime/v1/:path*`,
      },
    ];
  },
};

export default withNextra(nextConfig);
