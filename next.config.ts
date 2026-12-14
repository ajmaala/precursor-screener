import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Study pages read precomputed results from data/ at runtime with fs. Make sure those files
  // are bundled into the deployed server functions (data/cache is local-only and never shipped).
  outputFileTracingIncludes: {
    "/*": ["./data/*.json", "./data/*.json.gz"],
  },
  outputFileTracingExcludes: {
    "/*": ["./data/cache/**/*"],
  },
};

export default nextConfig;
