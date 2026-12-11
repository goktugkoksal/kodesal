import { describe, expect, it } from "vitest";

import { storedKey, withAgentKey } from "./keyfile.js";

const EXAMPLE = "# Settings\nAGENT_MNEMONIC=\n\nDEMETER_API_KEY=\nBACKEND_URL=http://localhost:3000\n";
const WORDS = "alpha beta gamma";

describe("writing the agent's key into its settings file", () => {
  it("starts from the example when there is no file yet", () => {
    expect(withAgentKey(undefined, EXAMPLE, WORDS)).toBe(
      "# Settings\nAGENT_MNEMONIC=alpha beta gamma\n\nDEMETER_API_KEY=\nBACKEND_URL=http://localhost:3000\n",
    );
  });

  it("fills the empty line of an existing file and keeps everything else", () => {
    const existing = "DEMETER_API_KEY=abc\nAGENT_MNEMONIC=\nSTREAM_HOST=100.64.0.9\n";
    expect(withAgentKey(existing, EXAMPLE, WORDS)).toBe(
      "DEMETER_API_KEY=abc\nAGENT_MNEMONIC=alpha beta gamma\nSTREAM_HOST=100.64.0.9\n",
    );
  });

  it("adds the line to a file that has none, whether or not it ends in a newline", () => {
    expect(withAgentKey("DEMETER_API_KEY=abc", EXAMPLE, WORDS)).toBe(
      "DEMETER_API_KEY=abc\nAGENT_MNEMONIC=alpha beta gamma\n",
    );
    expect(withAgentKey("DEMETER_API_KEY=abc\n", EXAMPLE, WORDS)).toBe(
      "DEMETER_API_KEY=abc\nAGENT_MNEMONIC=alpha beta gamma\n",
    );
  });

  it("never replaces a key that is already there", () => {
    for (const existing of ["AGENT_MNEMONIC=one two\n", 'X=1\nAGENT_MNEMONIC="one two"\n', "  AGENT_MNEMONIC = one two"]) {
      expect(withAgentKey(existing, EXAMPLE, WORDS)).toBeUndefined();
    }
  });

  it("does not take a commented-out line for a key", () => {
    expect(withAgentKey("# AGENT_MNEMONIC=one two\n", EXAMPLE, WORDS)).toBe(
      "# AGENT_MNEMONIC=one two\nAGENT_MNEMONIC=alpha beta gamma\n",
    );
  });
});

describe("the key a settings file holds", () => {
  it("is found with or without quotes", () => {
    expect(storedKey("AGENT_MNEMONIC=one two\n")).toBe("one two");
    expect(storedKey('AGENT_MNEMONIC="one two"\n')).toBe("one two");
  });

  it("is absent when the line is empty, commented out or missing", () => {
    expect(storedKey("AGENT_MNEMONIC=\n")).toBeUndefined();
    expect(storedKey("# AGENT_MNEMONIC=one two\n")).toBeUndefined();
    expect(storedKey("MNEMONIC=one two\n")).toBeUndefined();
  });
});
