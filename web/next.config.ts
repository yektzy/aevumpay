import type { NextConfig } from "next";

const config: NextConfig = {
  // The shared config package ships TypeScript source.
  transpilePackages: ["@aevum-kit/aevum"],
  // Standalone output for the Docker image (DoraHacks live-deployment evidence).
  output: "standalone",
};

export default config;
