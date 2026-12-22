import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { exists, readJson, withHome } from "../test_util.ts";
import { adapters } from "./mod.ts";

const remote = { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${TOKEN}", "X-Team": "acme" } };
const local = { command: "npx", args: ["-y", "pkg@${VERSION}"], env: { API_KEY: "${API_KEY}", MODE: "fast" } };

Deno.test("claude-code: converts remote and local servers", () =>
  withHome(async (home) => {
    const r = await adapters["claude-code"].apply({ remote, local }, [], false);
    assertEquals(r, { written: ["remote", "local"], skipped: [], changed: true });
    const doc = await readJson(join(home, ".claude.json"));
    assertEquals(doc.mcpServers.remote, {
      type: "http",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer ${TOKEN}", "X-Team": "acme" },
    });
    assertEquals(doc.mcpServers.local, {
      type: "stdio",
      command: "npx",
      args: ["-y", "pkg@${VERSION}"],
      env: { API_KEY: "${API_KEY}", MODE: "fast" },
    });
  }));

Deno.test("env var references use each agent's own syntax", () =>
  withHome(async (home) => {
    await adapters.cursor.apply({ remote }, [], false);
    assertEquals((await readJson(join(home, ".cursor", "mcp.json"))).mcpServers.remote.headers.Authorization, "Bearer ${env:TOKEN}");
    await adapters.opencode.apply({ remote, local }, [], false);
    const oc = (await readJson(join(home, ".config", "opencode", "opencode.json"))).mcp;
    assertEquals(oc.remote, { type: "remote", url: "https://example.com/mcp", headers: { Authorization: "Bearer {env:TOKEN}", "X-Team": "acme" }, enabled: true });
    assertEquals(oc.local.command, ["npx", "-y", "pkg@{env:VERSION}"]);
    assertEquals(oc.local.type, "local");
    await adapters.gemini.apply({ remote }, [], false);
    assertEquals((await readJson(join(home, ".gemini", "settings.json"))).mcpServers.remote.httpUrl, "https://example.com/mcp");
    await adapters.vscode.apply({ remote }, [], false);
    const path = Deno.build.os === "darwin"
      ? join(home, "Library", "Application Support", "Code", "User", "mcp.json")
      : join(home, ".config", "Code", "User", "mcp.json");
    assert((await readJson(path)).servers.remote);
  }));

Deno.test("json adapter keeps unrelated content and unmanaged servers", () =>
  withHome(async (home) => {
    const path = join(home, ".claude.json");
    await Deno.writeTextFile(path, JSON.stringify({ theme: "dark", mcpServers: { mine: { type: "stdio", command: "x" } } }));
    const r = await adapters["claude-code"].apply({ mine: local, other: local }, [], false);
    assertEquals(r.written, ["other"]);
    assertEquals(r.skipped, ["mine"]);
    const doc = await readJson(path);
    assertEquals(doc.theme, "dark");
    assertEquals(doc.mcpServers.mine, { type: "stdio", command: "x" }); // untouched
    assert(doc.mcpServers.other);
  }));

Deno.test("json adapter removes owned servers that are no longer wanted and is idempotent", () =>
  withHome(async (home) => {
    const path = join(home, ".claude.json");
    await Deno.writeTextFile(path, JSON.stringify({ theme: "dark" }));
    const first = await adapters["claude-code"].apply({ a: local, b: local }, [], false);
    const again = await adapters["claude-code"].apply({ a: local, b: local }, first.written, false);
    assertEquals(again.changed, false);
    const dropped = await adapters["claude-code"].apply({ a: local }, again.written, false);
    assertEquals(dropped.changed, true);
    const doc = await readJson(path);
    assertEquals(Object.keys(doc.mcpServers), ["a"]);
    assertEquals(doc.theme, "dark");
  }));

Deno.test("json adapter deletes a config that only held sofa's servers", () =>
  withHome(async (home) => {
    const path = join(home, ".cursor", "mcp.json");
    const r = await adapters.cursor.apply({ a: local }, [], false);
    assert(await exists(path));
    await adapters.cursor.apply({}, r.written, false);
    assertEquals(await exists(path), false);
    assertEquals(await exists(join(home, ".cursor")), false); // empty folder pruned, home itself stays
    assert(await exists(home));
  }));

Deno.test("json adapter refuses invalid JSON and leaves the file alone", () =>
  withHome(async (home) => {
    const path = join(home, ".claude.json");
    const text = '{ // comment\n "mcpServers": {} }';
    await Deno.writeTextFile(path, text);
    await assertRejects(() => adapters["claude-code"].apply({ a: local }, [], false), Error, "not plain JSON");
    assertEquals(await Deno.readTextFile(path), text);
  }));

Deno.test("dry run writes nothing", () =>
  withHome(async (home) => {
    const r = await adapters["claude-code"].apply({ a: local }, [], true);
    assertEquals(r.changed, true);
    assertEquals(await exists(join(home, ".claude.json")), false);
  }));

Deno.test("codex: writes a marker block with env references", () =>
  withHome(async (home) => {
    const path = join(home, ".codex", "config.toml");
    await Deno.mkdir(join(home, ".codex"));
    await Deno.writeTextFile(path, 'model = "o3"\n');
    const r = await adapters.codex.apply({ remote, local }, [], false);
    assertEquals(r.written, ["remote", "local"]);
    const toml = await Deno.readTextFile(path);
    assertStringIncludes(toml, 'model = "o3"');
    assertStringIncludes(toml, "# >>> sofa managed (do not edit) >>>");
    assertStringIncludes(toml, '[mcp_servers.remote]');
    assertStringIncludes(toml, 'bearer_token_env_var = "TOKEN"');
    assertStringIncludes(toml, 'http_headers = { X-Team = "acme" }');
    assertStringIncludes(toml, 'env_vars = ["API_KEY"]');
    assertStringIncludes(toml, 'env = { MODE = "fast" }');
  }));

Deno.test("codex: skips unmanaged tables, is idempotent and removes its block", () =>
  withHome(async (home) => {
    const path = join(home, ".codex", "config.toml");
    await Deno.mkdir(join(home, ".codex"));
    await Deno.writeTextFile(path, 'model = "o3"\n\n[mcp_servers.mine]\ncommand = "x"\n');
    const first = await adapters.codex.apply({ mine: local, other: local }, [], false);
    assertEquals(first.skipped, ["mine"]);
    assertEquals(first.written, ["other"]);
    const again = await adapters.codex.apply({ mine: local, other: local }, first.written, false);
    assertEquals(again.changed, false);
    await adapters.codex.apply({}, again.written, false);
    assertEquals(await Deno.readTextFile(path), 'model = "o3"\n\n[mcp_servers.mine]\ncommand = "x"\n');
  }));

Deno.test("codex: deletes a config that only held the sofa block", () =>
  withHome(async (home) => {
    const r = await adapters.codex.apply({ a: local }, [], false);
    assert(await exists(join(home, ".codex", "config.toml")));
    await adapters.codex.apply({}, r.written, false);
    assertEquals(await exists(join(home, ".codex")), false);
  }));
