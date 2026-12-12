import { describe, expect, it } from "vitest";

import { firstSettings, storedKey, withAgentKey, withBackendUrl, withSettings } from "./keyfile.js";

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

describe("writing settings into the file", () => {
  const example = [
    "# The backend.",
    "BACKEND_URL=http://localhost:3000",
    "",
    "# Optional. Which host.",
    "# MOONLIGHTWEB_HOST=",
    "PUBLIC_PLAY_URL=",
    "",
  ].join("\n");

  it("sets a setting on the line it has, live or commented out, and adds the rest at the end", () => {
    expect(
      withSettings(example, {
        BACKEND_URL: "http://100.64.0.2:3000",
        MOONLIGHTWEB_HOST: "moonlightweb-native-host",
        PUBLIC_PLAY_URL: "https://100.64.0.9",
        MOONLIGHTWEB_APP: "Display 1",
      }),
    ).toBe(
      [
        "# The backend.",
        "BACKEND_URL=http://100.64.0.2:3000",
        "",
        "# Optional. Which host.",
        "MOONLIGHTWEB_HOST=moonlightweb-native-host",
        "PUBLIC_PLAY_URL=https://100.64.0.9",
        "MOONLIGHTWEB_APP=Display 1",
        "",
      ].join("\n"),
    );
  });

  it("leaves a setting alone whose name only ends the same", () => {
    expect(withSettings("MY_BACKEND_URL=a\n", { BACKEND_URL: "b" })).toBe("MY_BACKEND_URL=a\nBACKEND_URL=b\n");
  });

  it("writes a value as it is, also one with $ or a backslash in it", () => {
    expect(withSettings("STEAM_DIR=\n", { STEAM_DIR: "D:\\Games\\$1 Steam" })).toBe("STEAM_DIR=D:\\Games\\$1 Steam\n");
  });

  it("refuses a value of more than one line, and a name that is none", () => {
    expect(() => withSettings(example, { BACKEND_URL: "http://x\nAGENT_MNEMONIC=mine" })).toThrow(/single line/);
    expect(() => withSettings(example, { "bad name": "x" })).toThrow(/not the name/);
  });
});

describe("a first settings file", () => {
  const example = "AGENT_MNEMONIC=\nDEMETER_API_KEY=\nBACKEND_URL=http://localhost:3000\n# MOONLIGHTWEB_HOST=\n";

  it("is the example with the new key and what the environment holds", () => {
    expect(
      firstSettings(undefined, example, "one two three", {
        DEMETER_API_KEY: " dmtr_key ",
        BACKEND_URL: "http://100.64.0.2:3000",
        MOONLIGHTWEB_HOST: "moonlightweb-native-host",
        MOONLIGHTWEB_APP: "",
        PATH: "/usr/bin",
        AGENT_MNEMONIC: "somebody else's words",
      }),
    ).toBe(
      "AGENT_MNEMONIC=one two three\nDEMETER_API_KEY=dmtr_key\nBACKEND_URL=http://100.64.0.2:3000\nMOONLIGHTWEB_HOST=moonlightweb-native-host\n",
    );
  });

  it("is not made when a file exists, whatever is in it", () => {
    expect(firstSettings("", example, "one two three", {})).toBeUndefined();
    expect(firstSettings("AGENT_MNEMONIC=old words\n", example, "one two three", { BACKEND_URL: "x" })).toBeUndefined();
  });
});

describe("pointing an existing settings file at another marketplace", () => {
  const file = "AGENT_MNEMONIC=one two three\n# Where the backend runs.\nBACKEND_URL=http://100.64.0.2:3000\nPUBLIC_PLAY_URL=\n";

  it("changes the BACKEND_URL line and nothing else", () => {
    expect(withBackendUrl(file, "https://playmeter.io/")).toBe(
      "AGENT_MNEMONIC=one two three\n# Where the backend runs.\nBACKEND_URL=https://playmeter.io\nPUBLIC_PLAY_URL=\n",
    );
  });

  it("has nothing to change for the address the file has, none, or one that is no web address", () => {
    expect(withBackendUrl(file, "http://100.64.0.2:3000/")).toBeUndefined();
    expect(withBackendUrl(file, undefined)).toBeUndefined();
    expect(withBackendUrl(file, "  ")).toBeUndefined();
    expect(withBackendUrl(file, "playmeter.io")).toBeUndefined();
  });

  it("adds the line to a file without one", () => {
    expect(withBackendUrl("AGENT_MNEMONIC=one\n", "https://playmeter.io")).toBe(
      "AGENT_MNEMONIC=one\nBACKEND_URL=https://playmeter.io\n",
    );
  });
});
