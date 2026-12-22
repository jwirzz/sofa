import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { join } from "node:path";
import { loadConfig, loadState, resolveEnvs, type SofaConfig } from "./config.ts";

async function repo(shared: string, local?: string) {
  const dir = await Deno.makeTempDir({ prefix: "sofa-cfg-" });
  await Deno.writeTextFile(join(dir, "sofa.yaml"), shared);
  if (local) await Deno.writeTextFile(join(dir, "sofa.local.yaml"), local);
  return dir;
}

const cfg = (environments: SofaConfig["environments"]): SofaConfig => ({
  version: 1,
  agents: [],
  mcps: { a: {}, b: {} },
  skills: { s: {} },
  environments,
});

Deno.test("loadConfig layers the local file: local wins by name, environments are unioned", async () => {
  const dir = await repo(
    "agents: [claude-code]\nmcps:\n  a: { command: shared }\nenvironments:\n  base: { mcps: [a] }\n",
    "agents: [codex]\nmcps:\n  a: { command: local }\n  b: { command: b }\nenvironments:\n  base: { mcps: [b] }\n  extra: { mcps: [a] }\n",
  );
  const c = await loadConfig(dir);
  assertEquals(c.agents, ["claude-code", "codex"]);
  assertEquals(c.mcps.a.command, "local");
  assertEquals(c.environments.base.mcps, ["a", "b"]);
  assertEquals(Object.keys(c.environments), ["base", "extra"]);
  const sharedOnly = await loadConfig(dir, false);
  assertEquals(sharedOnly.mcps.a.command, "shared");
  assertEquals(sharedOnly.agents, ["claude-code"]);
});

Deno.test("loadConfig explains a missing sofa.yaml", async () => {
  const dir = await Deno.makeTempDir();
  await assertRejects(() => loadConfig(dir), Error, "sofa init");
});

Deno.test("resolveEnvs follows extends and dedupes", () => {
  const c = cfg({ base: { mcps: ["a"] }, dev: { extends: ["base"], mcps: ["a", "b"], skills: ["s"] } });
  assertEquals(resolveEnvs(c, ["dev"]), { mcps: ["a", "b"], skills: ["s"] });
});

Deno.test("resolveEnvs rejects unknown references and cycles", () => {
  assertThrows(() => resolveEnvs(cfg({ x: { mcps: ["nope"] } }), ["x"]), Error, 'unknown MCP "nope"');
  assertThrows(() => resolveEnvs(cfg({ x: { skills: ["nope"] } }), ["x"]), Error, 'unknown skill "nope"');
  assertThrows(() => resolveEnvs(cfg({}), ["x"]), Error, 'unknown environment "x"');
  assertThrows(() => resolveEnvs(cfg({ x: { extends: ["y"] }, y: { extends: ["x"] } }), ["x"]), Error, "x -> y -> x");
});

Deno.test("loadState reads old state files and defaults the new fields", async () => {
  const dir = await Deno.makeTempDir();
  assertEquals(await loadState(dir), { active: {}, owned: {}, installed: {} });
  await Deno.writeTextFile(join(dir, ".state.json"), JSON.stringify({ active: ["dev"] }));
  assertEquals((await loadState(dir)).active, { global: ["base", "dev"] });
});
