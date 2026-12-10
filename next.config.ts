import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The ML models and replay feed are read from disk at runtime; ship them with every server function.
  outputFileTracingIncludes: { "/**": ["./ml-data/**"] },
};

export default nextConfig;
