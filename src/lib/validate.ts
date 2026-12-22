import { resolveEnvs, type SofaConfig } from "./config.ts";

export interface Issue {
  level: "error" | "warning";
  where: string;
  msg: string;
}

export interface ValidateContext {
  /** ids of the supported agents */
  agents: string[];
  /** does `<repo>/<path>/SKILL.md` exist? */
  hasSkillMd: (path: string) => boolean;
}

const KNOWN_KEYS = ["version", "agents", "mcps", "skills", "environments"];
const NAME = /^[\w.-]+$/;
const SECRET_KEY = /token|secret|password|passwd|credential|api[-_]?key|authorization/i;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isStrMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === "string");
const hasVarRef = (v: string) => /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(v);

/** A literal value that looks like a credential: it should be a `${VAR}` reference instead. */
function plaintextSecret(key: string, value: string): boolean {
  if (!value || hasVarRef(value)) return false;
  if (/^(bearer|basic|token)\s+\S+/i.test(value)) return true;
  return SECRET_KEY.test(key);
}

/** Checks the parsed content of a sofa.yaml; never touches the file system itself. */
export function validateConfig(raw: unknown, ctx: ValidateContext): Issue[] {
  const issues: Issue[] = [];
  const error = (where: string, msg: string) => issues.push({ level: "error", where, msg });
  const warning = (where: string, msg: string) => issues.push({ level: "warning", where, msg });

  if (raw === null || raw === undefined) raw = {};
  if (!isObj(raw)) {
    error("sofa.yaml", "must be a mapping with agents, mcps, skills and environments");
    return issues;
  }
  for (const k of Object.keys(raw)) if (!KNOWN_KEYS.includes(k)) warning(k, "unknown top-level key, ignored by sofa");
  if (raw.version !== undefined && typeof raw.version !== "number") error("version", "must be a number");

  if (raw.agents !== undefined) {
    if (!isStrList(raw.agents)) error("agents", "must be a list of agent ids");
    else {
      for (const a of raw.agents) if (!ctx.agents.includes(a)) error("agents", `unknown agent "${a}" (known: ${ctx.agents.join(", ")})`);
    }
  }

  const mcps = raw.mcps ?? {};
  const skills = raw.skills ?? {};
  const envs = raw.environments ?? {};
  for (const [key, v] of [["mcps", mcps], ["skills", skills], ["environments", envs]] as const) {
    if (!isObj(v)) error(key, "must be a mapping");
  }

  if (isObj(mcps)) {
    for (const [name, s] of Object.entries(mcps)) {
      const at = `mcps.${name}`;
      if (!NAME.test(name)) error(at, "name may only contain letters, digits, _, - and .");
      if (!isObj(s)) {
        error(at, "must be a mapping with url or command");
        continue;
      }
      const { url, command, args, headers, env, only } = s;
      if ((url === undefined) === (command === undefined)) error(at, "needs exactly one of url or command");
      if (url !== undefined && (typeof url !== "string" || !/^https?:\/\//.test(url) && !/^\$\{/.test(url))) error(`${at}.url`, "must be an http(s) URL");
      if (command !== undefined && (typeof command !== "string" || !command)) error(`${at}.command`, "must be a non-empty string");
      if (args !== undefined && (!isStrList(args) || url !== undefined)) error(`${at}.args`, url !== undefined ? "only works with command" : "must be a list of strings");
      if (headers !== undefined) {
        if (!isStrMap(headers) || command !== undefined) error(`${at}.headers`, command !== undefined ? "only works with url" : "must map names to strings");
        else {
          for (const [h, val] of Object.entries(headers)) {
            if (plaintextSecret(h, val)) error(`${at}.headers.${h}`, "looks like a plaintext secret, use a ${VAR} reference");
          }
        }
      }
      if (env !== undefined) {
        if (!isStrMap(env) || url !== undefined) error(`${at}.env`, url !== undefined ? "only works with command" : "must map names to strings");
        else {
          for (const [k, val] of Object.entries(env)) {
            if (plaintextSecret(k, val)) error(`${at}.env.${k}`, "looks like a plaintext secret, use a ${VAR} reference");
          }
        }
      }
      if (only !== undefined) {
        if (!isStrList(only)) error(`${at}.only`, "must be a list of agent ids");
        else for (const a of only) if (!ctx.agents.includes(a)) error(`${at}.only`, `unknown agent "${a}"`);
      }
    }
  }

  if (isObj(skills)) {
    for (const [name, e] of Object.entries(skills)) {
      const at = `skills.${name}`;
      if (!NAME.test(name)) error(at, "name may only contain letters, digits, _, - and .");
      if (!isObj(e)) {
        error(at, "must be a mapping with source or path");
        continue;
      }
      const { source, skill, ref, path } = e;
      if ((source === undefined) === (path === undefined)) {
        error(at, "needs exactly one of source (from a repo) or path (custom skill in this repo)");
        continue;
      }
      if (source !== undefined) {
        if (typeof source !== "string" || !source) error(`${at}.source`, "must be a non-empty string");
        if (skill !== undefined && typeof skill !== "string") error(`${at}.skill`, "must be a string");
        if (ref !== undefined && (typeof ref !== "string" || !ref)) error(`${at}.ref`, "must be a commit, tag or branch name");
        if (ref === undefined) warning(at, "not pinned to a version, run sofa skill update " + name);
      } else {
        if (skill !== undefined || ref !== undefined) error(at, "skill and ref only work with source");
        if (typeof path !== "string" || !path) error(`${at}.path`, "must be a non-empty string");
        else if (path.startsWith("/") || path.split(/[\\/]/).includes("..")) error(`${at}.path`, "must stay inside the sofa repo");
        else if (!ctx.hasSkillMd(path)) error(`${at}.path`, `no SKILL.md in ${path}`);
      }
    }
  }

  if (isObj(envs) && isObj(mcps) && isObj(skills)) {
    const norm: SofaConfig = { version: 1, agents: [], mcps: {}, skills: {}, environments: {} };
    for (const k of Object.keys(mcps)) norm.mcps[k] = {};
    for (const k of Object.keys(skills)) norm.skills[k] = {};
    for (const [name, e] of Object.entries(envs)) {
      const at = `environments.${name}`;
      if (!NAME.test(name)) error(at, "name may only contain letters, digits, _, - and .");
      if (e !== null && !isObj(e)) {
        error(at, "must be a mapping with extends, mcps and skills");
        continue;
      }
      const def = (e ?? {}) as Record<string, unknown>;
      let shapeOk = true;
      for (const k of ["extends", "mcps", "skills"]) {
        if (def[k] !== undefined && !isStrList(def[k])) {
          error(`${at}.${k}`, "must be a list of names");
          shapeOk = false;
        }
      }
      if (shapeOk) norm.environments[name] = def as SofaConfig["environments"][string];
    }
    const seen = new Set<string>();
    for (const name of Object.keys(norm.environments)) {
      try {
        resolveEnvs(norm, [name]);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // a cycle is found from each of its members; report it once
        const cycle = msg.match(/^environment cycle: (.*)$/);
        const key = cycle ? "cycle:" + [...new Set(cycle[1].split(" -> "))].sort().join(",") : msg;
        if (!seen.has(key)) error(`environments.${name}`, msg);
        seen.add(key);
      }
    }
    const used = { mcps: new Set<string>(), skills: new Set<string>() };
    for (const e of Object.values(norm.environments)) {
      e.mcps?.forEach((m) => used.mcps.add(m));
      e.skills?.forEach((s) => used.skills.add(s));
    }
    for (const k of Object.keys(mcps)) if (!used.mcps.has(k)) warning(`mcps.${k}`, "not part of any environment");
    for (const k of Object.keys(skills)) if (!used.skills.has(k)) warning(`skills.${k}`, "not part of any environment");
  }
  return issues;
}
