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
  // Every Next process started in this project writes to one build directory, so a dev
  // server and an e2e run cannot coexist: `pretest:e2e` builds over `.next` and wipes the
  // running dev server's manifests (`ENOENT .next/server/pages/_app/build-manifest.json`),
  // and the e2e dev server then fights it for the same files. The e2e flow sets
  // `NEXT_DIST_DIR=.next-e2e` and leaves `.next` to whoever is developing. Production never
  // sets it — the Dockerfile and `setup-vm-caddy.sh` read `.next` paths directly.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  experimental: {
    // Next compiles in a child process that exits when the compile is done, unless the config
    // has a custom `webpack` hook, which nextra adds. Then the compile runs in the build's main
    // process and keeps its memory through the type check and trace collection that follow.
    // The image build (root Dockerfile) and the e2e build on the CI runner (VM 104, 3.76 GiB)
    // set this to get the child back. Unset, as in a local `npm run build`, the value stays
    // `undefined` and Next keeps its default.
    webpackBuildWorker: process.env.NEXT_WEBPACK_BUILD_WORKER === "1" || undefined,
  },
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
