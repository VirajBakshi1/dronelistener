import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve the directory of this config file regardless of CJS/ESM loading.
// Next 16 loads next.config.ts via its own loader which may run as ESM
// (where __dirname is undefined) or CJS, so we handle both.
const here =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactCompiler: false,
  // Pin the workspace root to this app's directory so Next doesn't pick up
  // an unrelated lockfile higher in the tree (e.g. ~/package.json).
  turbopack: {
    root: here,
  },
  // Allow phones/tablets on the LAN to load dev chunks. We accept any IPv4
  // host since the dev server only listens locally and we're behind HTTPS.
  allowedDevOrigins: ["*", "192.168.1.54", "localhost"],
};

export default nextConfig;
