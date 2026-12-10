import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/index.js";

const saved = {
  license: process.env.MERGECLAUSE_LICENSE,
  xdg: process.env.XDG_CONFIG_HOME,
  fetch: globalThis.fetch,
};

afterEach(() => {
  restoreEnv("MERGECLAUSE_LICENSE", saved.license);
  restoreEnv("XDG_CONFIG_HOME", saved.xdg);
  globalThis.fetch = saved.fetch;
});

describe("mergeclause license", () => {
  it("exits 0 with the AGPL notice when no key is present", async () => {
    await isolateConfig();
    const captured = capture();
    const code = await main(["license"], captured.io);
    expect(code).toBe(0);
    expect(captured.out).toBe("No commercial license found (open-source AGPLv3 use is free)\n");
    expect(captured.err).toBe("");
  });

  it("accepts the verify alias and --json", async () => {
    await isolateConfig();
    const captured = capture();
    const code = await main(["license", "verify", "--json"], captured.io);
    expect(code).toBe(0);
    expect(JSON.parse(captured.out)).toMatchObject({
      state: "missing",
      exitCode: 0,
      message: "No commercial license found (open-source AGPLv3 use is free)",
    });
  });

  it("rejects a present key that does not verify", async () => {
    await isolateConfig();
    process.env.MERGECLAUSE_LICENSE = "not-a-real-key";
    const captured = capture();
    const code = await main(["license", "verify"], captured.io);
    expect(code).toBe(1);
    expect(captured.out).toBe("Invalid or expired license key\n");
    expect(captured.err).toBe("");
  });

  it("does not phone home unless --online is set", async () => {
    await isolateConfig();
    process.env.MERGECLAUSE_LICENSE = "present";
    let calls = 0;
    globalThis.fetch = async (input, init) => {
      calls += 1;
      expect(String(input)).toBe("https://mergeclause.com/api/license/verify");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ key: "present" });
      return new Response(JSON.stringify({ status: "canceled" }), { status: 200 });
    };

    const offline = capture();
    const offlineCode = await main(["license"], offline.io);
    expect(offlineCode).toBe(1);
    expect(calls).toBe(0);
    expect(offline.out).toBe("Invalid or expired license key\n");
    expect(offline.err).toBe("");

    const online = capture();
    const onlineCode = await main(["license", "--online", "--json"], online.io);
    expect(onlineCode).toBe(1);
    expect(calls).toBe(1);
    const parsed = JSON.parse(online.out) as { message: string; exitCode: number; online: { status: string } };
    expect(parsed.exitCode).toBe(1);
    expect(parsed.message).toBe("Invalid or expired license key · canceled");
    expect(parsed.online.status).toBe("canceled");
  });

  it("exits 3 for an unknown license subcommand", async () => {
    await isolateConfig();
    const captured = capture();
    const code = await main(["license", "checkout"], captured.io);
    expect(code).toBe(3);
    expect(captured.err).toContain("unknown license command checkout");
  });
});

async function isolateConfig(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "mergeclause-cli-license-"));
  delete process.env.MERGECLAUSE_LICENSE;
  process.env.XDG_CONFIG_HOME = home;
  return home;
}

function restoreEnv(name: "MERGECLAUSE_LICENSE" | "XDG_CONFIG_HOME", value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function capture(): { io: Io; out: string; err: string } {
  const state = { out: "", err: "" };
  return {
    io: {
      stdout: (chunk) => {
        state.out += chunk;
      },
      stderr: (chunk) => {
        state.err += chunk;
      },
    },
    get out() {
      return state.out;
    },
    get err() {
      return state.err;
    },
  };
}
