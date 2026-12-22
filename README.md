# sofa (simple one-file agent configuration)

```
 .-="""""""""""=-.
 | . . . . . . . |                __
 | .'.'.'.'.'.'. |     ___  ___  / _| __ _
()_______________()   / __|/ _ \| |_ / _` |
||_______________||   \__ \ (_) |  _| (_| |
 W               W    |___/\___/|_|  \__,_|
```

sofa manages the skills and MCP servers of your AI coding agents from one file. You install them once, group them into environments, and sofa sets them up for Claude Code, Cursor, Codex and others, in a single project or globally.
## Install
```sh
curl -fsSL https://raw.githubusercontent.com/jwirzz/sofa/main/install.sh | sh
```

Installs to `~/.sofa/bin` pin a version with `SOFA_VERSION=v0.1.0`.

## Usage
```sh
sofa <command> [options]
```

```sh
sofa init [--from <url>]   # create ~/.sofa with sofa.yaml and a default `sofa` skill

sofa skill add <owner/repo> [-s <skill>] [-e <env>]   # skills from npx skills (e.g. anthropics/skills -s docx)
sofa skill add <./path> [-e <env>]      # your own skill folder, copied into ~/.sofa/skills
sofa skill add anthropics/skills#<tag|commit> -s docx   # pin a version (the fetched commit is always recorded as ref)
sofa skill update [names...]            # fetch the latest version and re-pin sofa.yaml
sofa skill list                         # installed skills with author and pinned version
sofa skill rm [names...]                # remove skills
sofa migrate                            # import skills from `npx skills`

sofa mcp add <name> <url> [-H "Key: value"] [-E <env>]      # remote MCP server
sofa mcp add <name> [-e KEY=value] [-E <env>] -- <cmd> [args]   # local MCP server (command after --)
sofa mcp list                           # MCPs from sofa.yaml and where they are written
sofa mcp rm [names...]                  # remove MCPs (also from environments)

sofa env list                           # environments and where they are active
sofa env edit [name]                    # pick skills and MCPs for an environment
sofa env use [names...] [-g]            # link skills (project, or globally with -g; -g also writes MCPs)
sofa env off [-g]                       # remove everything sofa set up there

sofa sync [--no-pull]                   # git pull ~/.sofa, install missing skills, re-apply active environments
sofa validate [-d <dir>] [--strict]     # check sofa.yaml (references, shapes, plaintext secrets), exit 1 on errors

sofa coverup [--here] [--undo]          # keep AI agents out of commit messages
```

MCPs are added in `~/.sofa/sofa.yaml`:

```yaml
mcps:
  playwright:
    command: npx
    args: ["-y", "@playwright/mcp@latest"]
  github:
    url: https://api.githubcopilot.com/mcp/
    headers: { Authorization: "Bearer ${GITHUB_TOKEN}" }
environments:
  base:
    mcps: [playwright]
```
## Local config

Anything you don't want to share through git goes in `~/.sofa/sofa.local.yaml` (same format as `sofa.yaml`) and `~/.sofa/skills.local/`. Both are gitignored and layered on top of the shared config: local MCPs and skills win by name, and environments of the same name are merged.

The commands that edit the config take `-l, --local` to write there instead: `sofa skill add -l`, `sofa skill rm -l`, `sofa env edit -l`, `sofa migrate -l`, `sofa mcp add -l`, `sofa mcp rm -l`.

## Working in a team

Keep `~/.sofa` in a shared git repo. Everything personal stays in `sofa.local.yaml` and `skills.local/`.

```sh
sofa init --from git@github.com:acme/sofa.git   # new teammate: clone the shared setup
sofa env use -g                                 # activate environments (skills and MCPs) for all agents
sofa sync                                       # later: pull changes and re-apply everything
```

- **Pinned skills.** Skills from a repo carry a `ref` (the commit they were fetched at) in `sofa.yaml`. `sofa sync` installs missing skills at exactly that commit and refetches a skill when its `ref` changes. `sofa skill update` moves the pin forward, so a version bump is a normal pull request.
- **Secrets** never go into the repo. Use `${VAR}` references in `headers` and `env`; `sofa validate` rejects literal tokens.
- **Review in CI.** Add `sofa validate --strict` to the shared repo, for example:

```yaml
# .github/workflows/sofa.yml in the team repo
on: pull_request
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: curl -fsSL https://raw.githubusercontent.com/jwirzz/sofa/main/install.sh | sh
      - run: ~/.sofa/bin/sofa validate --strict --dir .
```

## Development

```sh
deno task test    # unit tests (adapters, config, validation)
deno task check   # type check
```
