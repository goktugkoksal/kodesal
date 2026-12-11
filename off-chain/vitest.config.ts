import { defineConfig } from "vitest/config";

// Test files run one after another: the devnet tests all fund their wallets
// from the same faucet, which fails when two top-ups overlap.
export default defineConfig({
  test: { fileParallelism: false },
});
