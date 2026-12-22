import { Command } from "@commander-js/extra-typings";
import { bold, dim, red, yellow } from "@std/fmt/colors";
import { join } from "node:path";
import { parse } from "yaml";
import { adapters } from "../lib/adapters/mod.ts";
import { sofaHome } from "../lib/config.ts";
import { type Issue, validateConfig } from "../lib/validate.ts";
import { fail, ok } from "../lib/ui.ts";

export const validate = new Command("validate")
  .alias("check")
  .description("Check sofa.yaml for mistakes (references, shapes, plaintext secrets); exits 1 on errors, good for CI")
  .option("-d, --dir <path>", "sofa repo to check (default: ~/.sofa)")
  .option("--strict", "treat warnings (unpinned skills, unused entries) as errors")
  .action(async (opts) => {
    const dir = opts.dir ?? sofaHome();
    const path = join(dir, "sofa.yaml");
    const text = await Deno.readTextFile(path).catch(() => fail(`${path} not found`));
    let raw: unknown;
    const issues: Issue[] = [];
    try {
      raw = parse(text);
    } catch (e) {
      return fail(`${path}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
    issues.push(...validateConfig(raw, {
      agents: Object.keys(adapters),
      hasSkillMd: (p) => {
        try {
          return Deno.statSync(join(dir, p, "SKILL.md")).isFile;
        } catch {
          return false;
        }
      },
    }));

    for (const i of issues) {
      console.log(`${i.level === "error" ? red("✗") : yellow("!")} ${bold(i.where)}  ${dim(i.msg)}`);
    }
    const errors = issues.filter((i) => i.level === "error").length;
    const warnings = issues.length - errors;
    if (errors || (opts.strict && warnings)) {
      console.log(`\n${errors} error(s), ${warnings} warning(s)`);
      Deno.exit(1);
    }
    ok(`${path} is valid${warnings ? dim(` (${warnings} warning(s))`) : ""}`);
  });
