import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolchainRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      fastify: path.join(toolchainRoot, "node_modules", "fastify", "fastify.js"),
      zod: path.join(toolchainRoot, "node_modules", "zod", "index.js"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 15_000,
  },
});
