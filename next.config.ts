import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Build a self-contained server (.next/standalone/server.js) for Docker or a plain VM behind Caddy.
  output: "standalone",
  serverExternalPackages: ["ldapts"],
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    // Product photos are small, pre-cropped WebP files; serve them as-is.
    unoptimized: true,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
