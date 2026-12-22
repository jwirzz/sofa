/** Test helper: run `fn` with HOME (and the agent-specific overrides) pointing at a fresh temp dir. */
export async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const vars = ["HOME", "USERPROFILE", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "PI_CODING_AGENT_DIR", "SOFA_HOME", "APPDATA"];
  const saved = Object.fromEntries(vars.map((v) => [v, Deno.env.get(v)]));
  const dir = await Deno.makeTempDir({ prefix: "sofa-test-" });
  for (const v of vars) Deno.env.delete(v);
  Deno.env.set("HOME", dir);
  try {
    return await fn(dir);
  } finally {
    for (const v of vars) saved[v] === undefined ? Deno.env.delete(v) : Deno.env.set(v, saved[v]!);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

export const exists = (p: string) => Deno.stat(p).then(() => true, () => false);
export const readJson = async (p: string) => JSON.parse(await Deno.readTextFile(p));
