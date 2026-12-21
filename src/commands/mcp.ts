import { Command } from "@commander-js/extra-typings";
import { bold, dim, green } from "@std/fmt/colors";
import { adapters } from "../lib/adapters/mod.ts";
import { loadConfig, loadState, sofaHome } from "../lib/config.ts";
import { err, fail, interactive, ok, pick } from "../lib/ui.ts";
import { envList, readConfig, setEnvList, writeConfig } from "./skill.ts";
import { isMap, isScalar, isSeq } from "yaml";

const list = new Command("list")
  .alias("ls")
  .description("List MCP servers from sofa.yaml and the agents they are written to")
  .action(async () => {
    const cfg = await loadConfig(sofaHome()).catch((e) => fail(e.message));
    const { owned } = await loadState(sofaHome());
    const names = Object.keys(cfg.mcps);
    if (!names.length) return console.log(dim("no MCPs in sofa.yaml"));
    const width = Math.max(...names.map((n) => n.length));
    for (const n of names) {
      const s = cfg.mcps[n] ?? {};
      // headers and env are left out on purpose: they often hold tokens
      const runs = s.url ?? [s.command, ...(s.args ?? [])].join(" ");
      const envs = Object.entries(cfg.environments).filter(([, e]) => e?.mcps?.includes(n)).map(([e]) => e);
      const agents = Object.entries(owned).filter(([, ms]) => ms.includes(n)).map(([id]) => adapters[id]?.label ?? id);
      const details = [
        runs,
        `envs: ${envs.join(", ") || "-"}`,
        agents.length && `in: ${agents.join(", ")}`,
        s.only && `only: ${s.only.join(", ")}`,
      ].filter(Boolean);
      console.log(`${agents.length ? green("●") : dim("○")} ${bold(n.padEnd(width))}  ${dim(details.join(" · "))}`);
    }
  });

// "KEY=value" / "Key: value" pairs -> record
function pairs(items: string[], sep: RegExp, what: string) {
  const out: Record<string, string> = {};
  for (const item of items) {
    const m = item.match(new RegExp(`^([^${sep.source}]+)${sep.source}\\s*(.*)$`, "s"));
    if (!m) fail(`invalid ${what} "${item}"`);
    out[m[1].trim()] = m[2];
  }
  return out;
}

const add = new Command("add")
  .description("Add an MCP server to sofa.yaml")
  .usage("<name> <url> [options]\n       sofa mcp add <name> [options] -- <command> [args...]")
  .argument("<name>", "name of the server")
  .argument("<target...>", "URL of a remote server, or the command (after --) of a local one")
  .option("-H, --header <header...>", 'HTTP header for a remote server, e.g. "Authorization: Bearer ${TOKEN}"')
  .option("-e, --env <KEY=value...>", "environment variable for a local server")
  .option("--only <agents...>", "only write it to these agents")
  .option("-E, --environment <names...>", "add it to these environments (asks if omitted)")
  .option("-l, --local", "keep it local: sofa.local.yaml, not synced with git")
  .option("-f, --force", "overwrite an existing server of the same name")
  .action(async (name, target, opts) => {
    const doc = await readConfig(opts.local);
    const [first, ...rest] = target;
    const remote = /^https?:\/\//.test(first);
    if (remote && (rest.length || opts.env)) fail("a URL takes no arguments or --env, use -H for headers");
    if (!remote && opts.header) fail("-H only works with a URL");
    const server: Record<string, unknown> = remote ? { url: first } : { command: first };
    if (!remote && rest.length) server.args = rest;
    if (opts.header) server.headers = pairs(opts.header, /:/, "header");
    if (opts.env) server.env = pairs(opts.env, /=/, "env var");
    if (opts.only) {
      const unknown = opts.only.filter((a) => !adapters[a]);
      if (unknown.length) fail(`unknown agent ${unknown.join(", ")} (known: ${Object.keys(adapters).join(", ")})`);
      server.only = opts.only;
    }

    const exists = isMap(doc.get("mcps")) && (doc.get("mcps") as { has(k: string): boolean }).has(name);
    if (exists && !opts.force) fail(`${name} already exists, use --force to overwrite`);
    if (!isMap(doc.get("mcps"))) doc.set("mcps", doc.createNode({}));
    (doc.get("mcps") as { flow: boolean }).flow = false;
    doc.setIn(["mcps", name], doc.createNode(server));

    const known = Object.keys((await loadConfig(sofaHome()).catch(() => null))?.environments ?? {});
    let envs = opts.environment ?? [];
    if (!opts.environment && known.length && interactive()) {
      envs = await pick("Add to environments? (enter to skip)", known.map((value) => ({ value })));
    }
    for (const e of envs) setEnvList(doc, e, "mcps", [...new Set([...envList(doc, e, "mcps"), name])]);
    await writeConfig(doc, opts.local);
    ok(`${bold(name)}${opts.local ? dim(" (local)") : ""}${envs.length ? dim(` → ${envs.join(", ")}`) : ""}`);
    if (!envs.length) console.log(dim("not in any environment yet, add it with sofa env edit"));
    else console.log(dim("apply with sofa env use -g"));
  });

const remove = new Command("remove")
  .alias("rm")
  .description("Remove MCP servers from sofa.yaml")
  .argument("[names...]", "server names (asks if omitted)")
  .option("-l, --local", "remove from sofa.local.yaml")
  .action(async (names, opts) => {
    const doc = await readConfig(opts.local);
    const servers = doc.get("mcps");
    if (!names.length) {
      if (!interactive()) fail("which servers? pass their names (see sofa mcp list)");
      const have = isMap(servers) ? servers.items.map((i) => String(isScalar(i.key) ? i.key.value : i.key)) : [];
      if (!have.length) return console.log(dim("no MCPs in this file"));
      names = await pick("Remove which MCP servers?", have.map((value) => ({ value })));
    }
    for (const n of names) {
      if (!isMap(servers) || !servers.delete(n)) {
        err(`${n}: not found (see sofa mcp list)`);
        continue;
      }
      const envs = doc.get("environments");
      if (isMap(envs)) {
        for (const { value } of envs.items) {
          const list = isMap(value) ? value.get("mcps") : undefined;
          if (isSeq(list)) list.items = list.items.filter((i) => !(isScalar(i) && i.value === n));
        }
      }
      await writeConfig(doc, opts.local);
      ok(`${bold(n)} removed`);
    }
    console.log(dim("apply with sofa env use -g"));
  });

export const mcp = new Command("mcp")
  .description("MCP servers from sofa.yaml (activate them with sofa env use -g)")
  .addCommand(list)
  .addCommand(add)
  .addCommand(remove);
