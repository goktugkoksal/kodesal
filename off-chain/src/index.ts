// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { EscrowContract, signReceipt } from "kodesal-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables) live behind the "kodesal-off-chain/node"
// subpath so they never reach a browser bundle.
export * from "./contract.js";
export * from "./escrow.js";
export * from "./receipt.js";
export * from "./settings.js";
export * from "./signals.js";
export * from "./web.js";
