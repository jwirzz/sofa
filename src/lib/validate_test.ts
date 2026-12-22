import { assertEquals } from "@std/assert";
import { parse } from "yaml";
import { validateConfig } from "./validate.ts";

const ctx = { agents: ["claude-code", "codex"], hasSkillMd: (p: string) => p === "./skills/mine" };
const check = (yaml: string) => validateConfig(parse(yaml), ctx);
const errors = (yaml: string) => check(yaml).filter((i) => i.level === "error");
const where = (yaml: string) => errors(yaml).map((i) => i.where);

const GOOD = `
version: 1
agents: [claude-code, codex]
mcps:
  github:
    url: https://api.githubcopilot.com/mcp/
    headers: { Authorization: "Bearer \${GITHUB_TOKEN}" }
  playwright: { command: npx, args: ["-y", "@playwright/mcp@latest"], only: [claude-code] }
skills:
  mine: { path: ./skills/mine }
  docx: { source: anthropics/skills, skill: docx, ref: c82f95bc9d46711013adb11f692bcd915f559ce0 }
environments:
  base: { mcps: [github], skills: [mine] }
  dev: { extends: [base], mcps: [playwright], skills: [docx] }
`;

Deno.test("a correct config has no issues", () => {
  assertEquals(check(GOOD), []);
  assertEquals(check(""), []);
});

Deno.test("mcp shape errors", () => {
  assertEquals(where("mcps: { a: {} }"), ["mcps.a"]);
  assertEquals(where("mcps: { a: { url: 'https://x', command: y } }"), ["mcps.a"]);
  assertEquals(where("mcps: { a: { url: 'ftp://x' } }"), ["mcps.a.url"]);
  assertEquals(where("mcps: { a: { url: 'https://x', args: [y] } }"), ["mcps.a.args"]);
  assertEquals(where("mcps: { a: { command: y, headers: { A: b } } }"), ["mcps.a.headers"]);
  assertEquals(where("mcps: { a: { command: y, only: [vim] } }"), ["mcps.a.only"]);
  assertEquals(where("mcps: { 'a b': { command: y } }"), ["mcps.a b"]);
});

Deno.test("plaintext secrets are errors, variable references are fine", () => {
  assertEquals(where("mcps: { a: { url: 'https://x', headers: { Authorization: 'Bearer abc123' } } }"), ["mcps.a.headers.Authorization"]);
  assertEquals(where("mcps: { a: { url: 'https://x', headers: { X-Api-Key: abc123 } } }"), ["mcps.a.headers.X-Api-Key"]);
  assertEquals(where("mcps: { a: { command: y, env: { GITHUB_TOKEN: ghp_abc } } }"), ["mcps.a.env.GITHUB_TOKEN"]);
  assertEquals(errors("mcps: { a: { command: y, env: { GITHUB_TOKEN: '${GITHUB_TOKEN}', MODE: fast } } }"), []);
  assertEquals(errors("mcps: { a: { url: 'https://x', headers: { Authorization: 'Bearer ${T}', X-Team: acme } } }"), []);
});

Deno.test("skill shape errors", () => {
  assertEquals(where("skills: { a: {} }"), ["skills.a"]);
  assertEquals(where("skills: { a: { source: x/y, path: ./p } }"), ["skills.a"]);
  assertEquals(where("skills: { a: { path: ./skills/mine, ref: abc } }"), ["skills.a"]);
  assertEquals(where("skills: { a: { path: ./missing } }"), ["skills.a.path"]);
  assertEquals(where("skills: { a: { path: ../outside } }"), ["skills.a.path"]);
  assertEquals(where("skills: { a: { path: /etc } }"), ["skills.a.path"]);
});

Deno.test("unpinned source skills and unused entries are warnings", () => {
  const issues = check("mcps: { a: { command: x } }\nskills: { s: { source: o/r } }\nenvironments: { base: {} }");
  assertEquals(issues.map((i) => [i.level, i.where]), [
    ["warning", "skills.s"],
    ["warning", "mcps.a"],
    ["warning", "skills.s"],
  ]);
});

Deno.test("environment references, cycles and shapes", () => {
  assertEquals(where("environments: { base: { mcps: [nope] } }"), ["environments.base"]);
  assertEquals(where("environments: { base: { extends: [nope] } }"), ["environments.base"]);
  assertEquals(where("environments: { a: { extends: [b] }, b: { extends: [a] } }"), ["environments.a"]); // one report per cycle
  assertEquals(where("environments: { base: { mcps: nope } }"), ["environments.base.mcps"]);
  assertEquals(where("environments: { base: 5 }"), ["environments.base"]);
  assertEquals(errors("environments: { base: }"), []); // empty environment is fine
});

Deno.test("top level problems", () => {
  assertEquals(where("- a\n- b"), ["sofa.yaml"]);
  assertEquals(where("version: one"), ["version"]);
  assertEquals(where("agents: [vim]"), ["agents"]);
  assertEquals(where("mcps: [a]"), ["mcps"]);
  assertEquals(check("colour: red").map((i) => i.level), ["warning"]);
});
