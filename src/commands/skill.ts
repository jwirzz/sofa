import { Command } from "@commander-js/extra-typings";
import { bold, dim } from "@std/fmt/colors";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { type Document, isMap, isScalar, isSeq, parse, parseDocument } from "yaml";
import { home } from "../lib/adapters/mod.ts";
import { loadConfig, loadState, saveState, type SkillEntry, sofaHome, userCwd } from "../lib/config.ts";
import { err, fail, interactive, ok, pick, spinner, warn } from "../lib/ui.ts";

export const skillsDir = () => join(sofaHome(), "skills");
/** gitignored skills, added with `-l/--local` */
export const localSkillsDir = () => join(sofaHome(), "skills.local");
export const scopedSkillsDir = (local?: boolean) => local ? localSkillsDir() : skillsDir();
/** folder of an installed skill (local skills win over shared ones), or null */
export async function skillPath(name: string) {
  for (const dir of [localSkillsDir(), skillsDir()]) {
    const p = join(dir, name);
    if (await Deno.lstat(p).then(() => true, () => false)) return p;
  }
  return null;
}
const configPath = (local?: boolean) => join(sofaHome(), local ? "sofa.local.yaml" : "sofa.yaml");

/** Parsed sofa.yaml, or with `local` sofa.local.yaml (an empty document if it does not exist yet). */
export async function readConfig(local = false) {
  const path = configPath(local);
  const src = await Deno.readTextFile(path).catch((e) => {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
    if (local) return "";
    fail(`${path} not found, run sofa init first`);
  });
  const doc = parseDocument(src);
  if (doc.errors.length) fail(`${path}: ${doc.errors[0].message}`);
  return doc;
}

// the local files are meant to stay out of git; make sure of it even in repos cloned from elsewhere
async function ensureIgnored() {
  const exclude = join(sofaHome(), ".git", "info", "exclude");
  const cur = await Deno.readTextFile(exclude).catch(() => null);
  if (cur === null) return;
  const have = cur.split(/\r?\n/);
  const missing = ["sofa.local.yaml", "skills.local/"].filter((l) => !have.includes(l));
  if (missing.length) await Deno.writeTextFile(exclude, (cur.endsWith("\n") || !cur ? "" : "\n") + missing.join("\n") + "\n");
}

export async function writeConfig(doc: Document, local = false) {
  if (local) await ensureIgnored();
  await Deno.writeTextFile(configPath(local), doc.toString({ flowCollectionPadding: false }));
}

export function setSkill(doc: Document, name: string, entry: Record<string, string>) {
  const cur = doc.get("skills", true);
  const skills = isMap(cur) ? cur : doc.createNode({});
  if (isScalar(cur) && cur.comment) skills.commentBefore = cur.comment;
  skills.flow = false;
  skills.set(name, doc.createNode(entry));
  doc.set("skills", skills);
}

type EnvKey = "skills" | "mcps";

export function envList(doc: Document, env: string, key: EnvKey): string[] {
  const list = doc.getIn(["environments", env, key]);
  return isSeq(list) ? list.items.map((i) => String(isScalar(i) ? i.value : i)) : [];
}

// set an environment's skills or mcps, keeping the existing list style; creates the environment if needed
export function setEnvList(doc: Document, env: string, key: EnvKey, names: string[]) {
  const e = doc.getIn(["environments", env]);
  const list = isMap(e) ? e.get(key) : undefined;
  if (isSeq(list)) {
    list.items = list.items.filter((i) => isScalar(i) && names.includes(String(i.value)));
    for (const n of names) if (!envList(doc, env, key).includes(n)) list.add(doc.createNode(n));
    return;
  }
  const seq = doc.createNode(names);
  seq.flow = true;
  if (isMap(e)) e.set(key, seq);
  else doc.setIn(["environments", env], doc.createNode({ [key]: seq }));
}

function dropSkill(doc: Document, name: string) {
  const envs = doc.get("environments");
  if (isMap(envs)) {
    for (const { value } of envs.items) {
      const list = isMap(value) ? value.get("skills") : undefined;
      if (isSeq(list)) list.items = list.items.filter((i) => !(isScalar(i) && i.value === name));
    }
  }
  const skills = doc.get("skills");
  return isMap(skills) && skills.delete(name);
}

// a skill folder on disk (anywhere; a path to its SKILL.md works too), or null for a package like owner/repo
async function localDir(pkg: string) {
  const path = resolve(userCwd(), pkg.replace(/^~(?=$|[\\/])/, home()));
  const info = await Deno.stat(path).catch(() => null);
  if (info) return info.isFile ? dirname(path) : path;
  if (/^[.~]/.test(pkg) || isAbsolute(pkg)) fail(`${pkg}: no such file or directory`);
  return null;
}

const installedIn = async (dir: string) =>
  (await Array.fromAsync(Deno.readDir(dir)).catch(() => []))
    .filter((e) => e.isDirectory).map((e) => e.name).sort();
const installedSkills = async (local?: boolean) => installedIn(scopedSkillsDir(local));

/**
 * Runs `npx skills add` for a package or folder into `tmp` and returns the fetched skills (still inside `tmp`),
 * or null if the skills CLI failed. Skills that could not be installed are reported with err().
 */
export async function fetchSkills(pkg: string, names: string[] | undefined, tmp: string, ref?: string) {
  const args = ["-y", "skills", "add", ref ? `${pkg}#${ref}` : pkg, "-a", "universal", "--copy", "-y", "--json"];
  if (names?.length) args.push("-s", ...names);
  // keep skills CLI side effects (global lock, temp files, telemetry) inside tmp
  const env = {
    XDG_STATE_HOME: tmp,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    npm_config_update_notifier: "false",
  };
  const stop = spinner(`Fetching ${pkg} …`);
  const res = await new Deno.Command("npx", { args, cwd: tmp, env, stdin: "null" }).output().finally(stop);
  const text = new TextDecoder();
  let results: { name?: string; status: string; path?: string; reason?: string; error?: string }[];
  try {
    results = JSON.parse(text.decode(res.stdout));
  } catch {
    err(`skills add failed:\n${text.decode(res.stderr)}`);
    return null;
  }
  // the skills CLI records the commit it fetched in skills-lock.json (in its cwd)
  const lock = await Deno.readTextFile(join(tmp, "skills-lock.json")).then(JSON.parse, () => ({}));
  const found: { name: string; path: string; commit?: string }[] = [];
  for (const r of results) {
    if (r.status === "installed" && r.path && r.name) {
      found.push({ name: r.name, path: r.path, commit: lock.skills?.[r.name]?.commit });
    }
    else err(`${r.name ?? pkg}: ${r.reason ?? r.error ?? r.status}`);
  }
  return found;
}

export const shortRef = (ref?: string) => ref && /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref;

/** Replace `<root>/<dir>` with the freshly fetched skill folder. */
export async function placeSkill(fetchedPath: string, root: string, dir: string) {
  await Deno.mkdir(root, { recursive: true });
  const dest = join(root, dir);
  await Deno.remove(dest, { recursive: true }).catch(() => {});
  await Deno.rename(fetchedPath, dest);
}

const add = new Command("add")
  .alias("install")
  .description("Install skills via the skills CLI into ~/.sofa/skills and record them in sofa.yaml")
  .argument("<package>", "skill package (e.g. anthropics/skills, anthropics/skills#<tag|commit> to pick a version) or local path")
  .option("-s, --skill <names...>", "only install these skills (asks if omitted)")
  .option("-e, --env <names...>", "also add the skills to these environments (asks if omitted)")
  .option("-l, --local", "keep it local: sofa.local.yaml and skills.local/, not synced with git")
  .action(async (pkg, opts) => {
    const doc = await readConfig(opts.local);
    const localPath = await localDir(pkg);
    const fromDisk = localPath !== null;
    const destRoot = scopedSkillsDir(opts.local);
    await Deno.mkdir(destRoot, { recursive: true });
    const tmp = await Deno.makeTempDir({ dir: sofaHome() });
    const cleanup = () => {
      try {
        Deno.removeSync(tmp, { recursive: true });
      } catch { /* already removed */ }
    };
    globalThis.addEventListener("unload", cleanup); // Ctrl+C in a prompt exits without running finally
    try {
      const [source, wantedRef] = fromDisk ? [pkg, undefined] : pkg.split("#", 2);
      const fetched = await fetchSkills(localPath ?? source, opts.skill, tmp, wantedRef);
      if (!fetched) return;
      let found = fetched;
      if (!opts.skill && found.length > 1 && interactive()) {
        const names = await pick(`Which skills from ${bold(pkg)}?`, found.map((r) => ({ value: r.name })));
        found = found.filter((r) => names.includes(r.name));
      }
      if (!found.length) return warn("no skills installed");

      const known = Object.keys((await loadConfig(sofaHome()).catch(() => null))?.environments ?? {});
      let envs = opts.env ?? [];
      if (!opts.env && known.length && interactive()) {
        envs = await pick("Add to environments? (enter to skip)", known.map((value) => ({ value })));
      }
      for (const r of found) {
        const dir = basename(r.path);
        await placeSkill(r.path, destRoot, dir);
        // always pin to the commit that was actually fetched, even when only a branch or tag was asked for
        const ref = r.commit ?? wantedRef;
        const entry: Record<string, string> = fromDisk
          ? { path: `./${basename(destRoot)}/${dir}` }
          : { source, skill: r.name, ...(ref && { ref }) };
        setSkill(doc, dir, entry);
        if (!fromDisk && r.commit) await recordInstalled(dir, r.commit);
        for (const e of envs) setEnvList(doc, e, "skills", [...new Set([...envList(doc, e, "skills"), dir])]);
        await writeConfig(doc, opts.local);
        ok(`${bold(r.name)}${entry.ref ? dim(` @${shortRef(entry.ref)}`) : ""}${opts.local ? dim(" (local)") : ""}${envs.length ? dim(` → ${envs.join(", ")}`) : ""}`);
      }
      const created = envs.filter((e) => !known.includes(e));
      if (created.length) ok(`new environment: ${created.map((e) => bold(e)).join(", ")}`);
    } finally {
      cleanup();
    }
  });

/** remember on this machine which commit a skill folder was fetched at (used by sync to notice a changed ref) */
export async function recordInstalled(name: string, commit: string) {
  const state = await loadState(sofaHome());
  state.installed[name] = commit;
  await saveState(sofaHome(), state);
}

const update = new Command("update")
  .alias("upgrade")
  .description("Fetch the latest version of skills from their source and pin sofa.yaml to it")
  .argument("[names...]", "skills to update (default: all skills with a source)")
  .option("-l, --local", "update the skills of sofa.local.yaml")
  .action(async (names, opts) => {
    const doc = await readConfig(opts.local);
    const skills = (doc.toJS()?.skills ?? {}) as Record<string, SkillEntry>;
    const targets = (names.length ? names : Object.keys(skills)).filter((n) => {
      if (!skills[n]) err(`${n}: not in ${opts.local ? "sofa.local.yaml" : "sofa.yaml"} (see sofa skill list)`);
      else if (!skills[n].source) return names.includes(n) && (warn(`${n}: custom skill, nothing to update`), false);
      return !!skills[n]?.source;
    });
    const bySource = Map.groupBy(targets, (n) => skills[n].source!);
    const tmp = await Deno.makeTempDir({ dir: sofaHome() });
    try {
      for (const [source, group] of bySource) {
        const found = await fetchSkills(source, group.map((n) => skills[n].skill ?? n), tmp);
        for (const n of group) {
          const hit = found?.find((f) => f.name === (skills[n].skill ?? n));
          if (!hit) {
            if (found) err(`${n}: not found in ${source} any more`);
            continue;
          }
          const old = skills[n].ref;
          const same = hit.commit && old === hit.commit && await skillPath(n);
          if (same) {
            console.log(dim(`  ${n} already at ${shortRef(old)}`));
            continue;
          }
          await placeSkill(hit.path, scopedSkillsDir(opts.local), n);
          setSkill(doc, n, { source, skill: skills[n].skill ?? n, ...(hit.commit ? { ref: hit.commit } : {}) });
          await writeConfig(doc, opts.local);
          if (hit.commit) await recordInstalled(n, hit.commit);
          ok(`${bold(n)} ${dim(old ? `${shortRef(old)} → ${shortRef(hit.commit) ?? "latest"}` : `pinned ${shortRef(hit.commit) ?? ""}`)}`);
        }
      }
    } finally {
      await Deno.remove(tmp, { recursive: true }).catch(() => {});
    }
    if (targets.length) console.log(dim("  commit sofa.yaml and the skills folder so your team gets it with sofa sync"));
  });

// owner of the source repo (anthropics/skills, https://github.com/anthropics/skills -> anthropics), "custom" for own skills
export function skillAuthor(e?: SkillEntry | null) {
  if (e?.source) return e.source.replace(/^(https?:\/\/[^/]+\/|git@[^:]+:)/, "").split("/")[0];
  return e?.path ? "custom" : "unknown";
}

// description from the SKILL.md frontmatter, on one line
async function skillDescription(name: string) {
  const md = await Deno.readTextFile(join(await skillPath(name) ?? skillsDir(), "SKILL.md")).catch(() => "");
  const front = md.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
  try {
    return String(parse(front)?.description ?? "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

const list = new Command("list")
  .alias("ls")
  .description("List installed skills with author and description")
  .action(async () => {
    const localNames = new Set(await installedSkills(true));
    const names = [...new Set([...await installedSkills(), ...localNames])].sort();
    if (!names.length) return console.log(dim("no skills installed"));
    const catalog: Record<string, SkillEntry> = (await loadConfig(sofaHome()).catch(() => null))?.skills ?? {};
    const authors = names.map((n) => skillAuthor(catalog[n]));
    const nw = Math.max(...names.map((n) => n.length));
    const aw = Math.max(...authors.map((a) => a.length));
    const cols = Deno.stdout.isTerminal() ? Deno.consoleSize().columns : Infinity;
    for (const [i, n] of names.entries()) {
      const room = cols - nw - aw - 12;
      let desc = await skillDescription(n);
      if (desc.length > room) desc = desc.slice(0, Math.max(room - 1, 0)) + "…";
      console.log(`${bold(n.padEnd(nw))}  ${authors[i].padEnd(aw)}  ${dim(desc)}${localNames.has(n) ? dim(" [local]") : ""}${catalog[n]?.source ? dim(catalog[n].ref ? ` @${shortRef(catalog[n].ref)}` : " (unpinned)") : ""}`);
    }
  });

const remove = new Command("remove")
  .alias("rm")
  .description("Remove skills from ~/.sofa/skills and sofa.yaml")
  .argument("[names...]", "skill names (asks if omitted)")
  .option("-l, --local", "remove local skills (sofa.local.yaml and skills.local/)")
  .action(async (names, opts) => {
    const doc = await readConfig(opts.local);
    if (!names.length) {
      if (!interactive()) fail("which skills? pass their names (see sofa skill list)");
      const installed = await installedSkills(opts.local);
      if (!installed.length) return console.log(dim("no skills installed"));
      names = await pick("Remove which skills?", installed.map((value) => ({ value })));
    }
    for (const n of names) {
      const safe = !/[\\/]|^\.+$/.test(n);
      const onDisk = safe && await Deno.remove(join(scopedSkillsDir(opts.local), n), { recursive: true }).then(
        () => true,
        (e) => {
          if (e instanceof Deno.errors.NotFound) return false;
          throw e;
        },
      );
      const inConfig = safe && dropSkill(doc, n);
      if (!onDisk && !inConfig) {
        err(`${n}: not installed (see sofa skill list)`);
        continue;
      }
      await writeConfig(doc, opts.local);
      ok(`${bold(n)} removed`);
    }
  });

export const skill = new Command("skill")
  .description("Manage skills")
  .addCommand(add)
  .addCommand(list)
  .addCommand(update)
  .addCommand(remove);
