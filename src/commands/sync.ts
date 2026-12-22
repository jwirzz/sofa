import { Command } from "@commander-js/extra-typings";
import { bold, dim } from "@std/fmt/colors";
import { join } from "node:path";
import { loadConfig, loadState, resolveEnvs, saveState, sofaHome } from "../lib/config.ts";
import { err, fail, ok, warn } from "../lib/ui.ts";
import { applyEnvs } from "./env.ts";
import { fetchSkills, localSkillsDir, placeSkill, shortRef, skillPath, skillsDir } from "./skill.ts";

async function git(args: string[]) {
  try {
    const out = await new Deno.Command("git", { args, cwd: sofaHome(), stdout: "piped", stderr: "piped" }).output();
    const text = new TextDecoder();
    return { ok: out.success, out: text.decode(out.stdout).trim(), err: text.decode(out.stderr).trim() };
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return { ok: false, out: "", err: "git was not found in PATH" };
    throw e;
  }
}

/** Fast-forward ~/.sofa to its upstream. Returns false if nothing could be pulled (reported as a warning). */
async function pull() {
  const before = await git(["rev-parse", "HEAD"]);
  const res = await git(["pull", "--ff-only", "--quiet"]);
  if (!res.ok) {
    warn(`git pull failed, continuing with the local state: ${res.err.split("\n")[0] || "unknown error"}`);
    return;
  }
  const after = await git(["rev-parse", "HEAD"]);
  if (before.out !== after.out) {
    const n = await git(["rev-list", "--count", `${before.out}..${after.out}`]);
    ok(`pulled ${n.out || "new"} commit(s)`);
  } else console.log(dim("  sofa repo already up to date"));
}

export const sync = new Command("sync")
  .description("Pull the shared repo, install missing skills and re-apply the active environments")
  .option("--no-pull", "skip git pull (use the repo as it is)")
  .action(async (opts) => {
    const dir = sofaHome();
    if (opts.pull) {
      if (!await Deno.stat(join(dir, ".git")).then(() => true, () => false)) {
        warn(`${dir} is not a git repo, skipping pull`);
      } else await pull();
    }

    const cfg = await loadConfig(dir).catch((e) => fail(e.message));
    const shared = await loadConfig(dir, false);
    const state = await loadState(dir);
    const scopes = Object.entries(state.active);
    if (!scopes.length) {
      return console.log(dim("no environment is active yet, run sofa env use [-g] first"));
    }

    // install skills from sources that are missing on disk, one npx call per source
    const needed = new Set<string>();
    for (const [, envs] of scopes) {
      try {
        resolveEnvs(cfg, envs).skills.forEach((s) => needed.add(s));
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    }
    // fetch skills whose folder is missing or whose pinned ref changed since this machine fetched them,
    // one npx call per source and ref
    type Job = { name: string; skill: string; root: string };
    const jobs = new Map<string, { source: string; ref?: string; skills: Job[] }>();
    for (const name of needed) {
      const e = cfg.skills[name];
      const present = await skillPath(name);
      if (!e?.source) {
        if (!present) warn(`${bold(name)}: folder is missing${e?.path ? ` (${e.path})` : ""}, it should come with the repo`);
        continue;
      }
      if (!e.ref) warn(`${bold(name)}: not pinned to a version, run sofa skill update ${name}`);
      const drifted = !!e.ref && !!state.installed[name] && state.installed[name] !== e.ref;
      if (present && !drifted) continue;
      const key = `${e.source}#${e.ref ?? ""}`;
      const job = jobs.get(key) ?? { source: e.source, ref: e.ref, skills: [] };
      job.skills.push({ name, skill: e.skill ?? name, root: name in shared.skills ? skillsDir() : localSkillsDir() });
      jobs.set(key, job);
    }
    for (const { source, ref, skills } of jobs.values()) {
      const tmp = await Deno.makeTempDir({ dir });
      try {
        const found = await fetchSkills(source, skills.map((s) => s.skill), tmp, ref);
        for (const s of skills) {
          const hit = found?.find((f) => f.name === s.skill);
          if (!hit) {
            if (found) err(`${s.name}: not found in ${source}${ref ? ` at ${ref}` : ""}`);
            continue;
          }
          await placeSkill(hit.path, s.root, s.name);
          if (hit.commit) state.installed[s.name] = hit.commit;
          ok(`installed ${bold(s.name)} ${dim(`from ${source}${hit.commit ? ` @${shortRef(hit.commit)}` : ""}`)}`);
        }
      } finally {
        await Deno.remove(tmp, { recursive: true }).catch(() => {});
      }
    }

    // re-apply every scope that was activated before ("global" or a project path)
    for (const [scope, envs] of scopes) {
      if (scope !== "global" && !await Deno.stat(scope).then((i) => i.isDirectory, () => false)) {
        warn(`${scope}: project folder is gone, skipped`);
        continue;
      }
      const { mcps, wanted } = await applyEnvs(cfg, state, scope, envs);
      ok(`${bold(scope)}  ${dim(`${envs.join(", ")} · skills: ${wanted.length} · mcps: ${scope === "global" ? mcps.length : "n/a"}`)}`);
    }
    await saveState(dir, state);
  });
