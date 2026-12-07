import type { NextConfig } from "next";

const config: NextConfig = {
  // native module: load it from node_modules at runtime instead of bundling
  serverExternalPackages: ["better-sqlite3"],
  poweredByHeader: false,
};

export default config;
