# memory-project

Project memory you don't have to write. It reads the code, the comments and the git history, and shows what it finds as a graph: why things are the way they are, which TODOs have run out, and where the data a user types in ends up.

```bash
npx memory-project              # what's in this project
npx memory-project graph        # open the graph in the browser
npx memory-project why src/cart.ts:42   # why is this line the way it is
npx memory-project recap        # what changed since you were last here
npx memory-project seen "TypeError: …"  # has this bug been fixed before
npx memory-project rejected graphql     # was this tried and given up
npx memory-project check        # everything broken, for CI
npx memory-project rules sync   # one set of rules for CLAUDE.md, AGENTS.md, Cursor, Copilot
```

[Читать на русском](README.ru.md)

No AI and no network: everything is found by parsing. Works on any JS/TS project, best on Next.js with Prisma.

## What it finds

**Knowledge.** Comments that explain something, tagged or not:

```ts
// WHY: guests can order without an account, sign-up after payment converts better #checkout
// HACK: Safari 17 breaks resize, remove after the new observer lands
// TODO(until 2027-03-01): drop the feature flag
// TODO(when react >= 20): switch to use()
// ?: why is there a setTimeout 0 here
// @decision 0004
```

A plain comment that gives a reason ("instead of toLocaleString, so the server and the browser agree") counts too. Decision records from `docs/decisions` or `docs/adr` (MADR, adr-tools, frontmatter), `Decision:` and `Rejected:` trailers in commit messages, and reverted commits, which are decisions nobody wrote down.

**Product.** Pages, endpoints and server actions; which page calls which endpoint, with which fields; where a page links to; which services an endpoint talks to (payments, email, auth, password hashing…).

**Data.** Prisma models and columns, with personal data and secrets marked, and which field from which form is stored in which column. Status columns become little state machines, with a warning for values nothing ever sets.

**History.** Who changed a file, how often, and when it was last touched.

## Why is this line here

`why src/cart.ts:42` puts together everything that explains one line: the commit that last changed it and the reason in its message (`Why:` trailer or body), every earlier change of that line, the WHY/HACK/TODO comments right above it, the decisions that apply (by `@decision`, `[[link]]`, `affects` globs or a `Decision:` trailer, and which decision replaced a superseded one), the page or endpoint the file is part of, and who knows the file best. Leave out the line number to ask about the whole file. `--json` for scripts and agents.

## What changed while you were away

`recap` counts from your last recap in this project (or two weeks back the first time): commits and authors, added, removed and upgraded dependencies, new decisions, things tried and reverted, WHY/HACK/TODO comments added since, TODOs that have come due, the files that changed most, branches with work not in yours, uncommitted files. `--since 2w` or `--since 2026-11-01` for a window of your own.

## Decisions that know when they're outdated

A decision rests on assumptions. Write them so they can be checked, and `check` tells you when one stops holding:

```yaml
---
title: Zustand instead of Redux
status: accepted
assumes:
  - '!redux' # the package is not used
  - 'react >= 19' # a dependency's version
  - 'files src/store/** < 10' # the store stays small
  - 'lines src/store/** < 2000'
  - 'fewer than 5 people work on the frontend' # anything else: shown to check by hand
---
```

`check` fails on expired TODOs, decisions whose assumptions broke, decisions about files that are gone, and links to decisions that don't exist. `status: rejected` records what was tried and dropped; `rejected <words>` searches those together with `Rejected:` trailers, reverted commits and branches nobody touched for a month.

## Has this happened before

`seen` takes an error (or a piped test run) and looks for commits that fixed something like it: the error text in the message, the same words and names, the files and functions from the stack, plus WHY and HACK comments right above the line the stack points at. Every hit says why it matched: it's a lead, not a verdict.

## Chesterton's fence

`hook install` adds a pre-commit hook that warns when a commit deletes a WHY, HACK, DECISION or `@decision` comment, with who wrote it and when. A comment that only moved doesn't count. `--strict` blocks the commit instead; `hook uninstall` takes it out again. Works with husky.

## The graph

It opens folded: one circle per repo, with the calls between them. Click a circle to open it into folders, files and finally the things inside. A ring on a folded circle means something inside is broken or worth a look, a dashed purple one means personal data. The **All** view shows every node at once.

Ask the graph from any node's card: **what depends on it** (who reads this table, who calls this endpoint), **what it depends on**, and **path to…** another node. Each answer has its own link, so it can be sent to someone: `#impact=<id>`, `#deps=<id>`, `#path=<a>|<b>`, `#select=<id>`.

Five layers you switch on and off: architecture, knowledge, product, data, states. Click a node to see its file and line, why it's flagged, its assumptions, and everything it's connected to. The slider at the bottom replays the history: press play and watch the project grow from its first commit. `graph --export graph.html` saves one self-contained file to share.

Several repos at once: `npx memory-project graph ../web ../api`, or the folder that holds them: `npx memory-project graph ~/code/acme` (folders starting with `_` or `.` are skipped; `memory-project.json` with `{ "repos": ["web", "api"] }` picks them by hand). Supabase functions that call each other's repos by name (`call("desk-contacts-search", …)`, `` `${FILES_API_URL}/files-analyse` ``) are linked too. A call the frontend makes is linked to the endpoint the other repo serves, and if they disagree on the body (the page sends `tier`, the API reads `plan`) both ends are flagged.

## Rules for people and AI tools

Rules usually end up scattered: a CLAUDE.md here, AGENTS.md there, `.cursor/rules`, copilot instructions, Claude's memory on one laptop. `rules` keeps them in one place, in the repo, as plain Markdown.

```bash
npx memory-project rules import                 # CLAUDE.md, AGENTS.md, .cursor/rules, .github/copilot-instructions.md → docs/rules
npx memory-project rules import --claude-memory # plus Claude Code's memory for this folder
npx memory-project rules                        # what's in docs/rules
npx memory-project rules sync                   # write them back into the files each tool reads
npx memory-project rules sync --check           # for CI: fail when those files are out of date
```

The same rule written in two files becomes one. Two rules that say opposite things are pointed out. A rule from a nested `api/CLAUDE.md` or a `.cursor/rules` file with `globs` keeps where it applies.

`sync` writes between `<!-- memory-project:begin -->` and `<!-- memory-project:end -->` and never touches the rest of the file; rules already written there by hand aren't repeated. Accepted decisions from `docs/decisions` go in too, so an agent knows them before it starts.

Several repos: `rules import ../web ../api --shared ../platform`. Claude's memory for the folder above the repos (`--claude-memory`) counts as organisation rules too. Rules every repo has become organisation rules in the shared repo; each repo points at it with `memory-project.json`: `{ "shared": "../platform" }`, and `sync` puts both levels together.

## For AI agents

`context` prints what to know before touching the project or one file: rules, decisions in force, what was tried and rejected, notes left in the code, what the code does for the product, personal data it touches, what's broken. Plain Markdown, ready for a prompt.

```bash
npx memory-project context                       # the whole project
npx memory-project context src/api/orders.ts     # one file (or a folder, or file:line)
```

The same and more over MCP, so an agent asks by itself:

```bash
claude mcp add memory-project -- npx -y memory-project mcp
```

Tools: `context`, `why`, `search`, `rejected`, `seen`, `check`, `recap`. Nothing leaves the machine; no model is called.

## Pull requests

`diff` compares the branch with its merge base: decisions added or changed, what the branch breaks, WHY and HACK comments it deletes, columns with personal data it starts storing, new endpoints and pages, new TODOs, rule files it touches.

```yaml
# .github/workflows/memory.yml
on: pull_request
permissions: { contents: read, pull-requests: write }
jobs:
  memory:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: Rin-Boro/memory-project@master
        with:
          fail-on-broken: false # true: fail the job when the branch breaks something
```

The action keeps one comment per pull request up to date and attaches the graph as an artifact. Locally: `npx memory-project diff --base main`.

[doctor-project](https://github.com/Rin-Boro/doctor-project) has a lighter `decisions` check of its own.

## Limits

- Product analysis knows Next.js (app and pages router), React Router, Express, Fastify, Hono, Nest, server actions and Supabase Edge Functions; data comes from a Prisma schema or SQL migrations. Everything else is shown as code and comments only.
- Personal data is found by column names, never by reading data. Treat it as a list to check, not a verdict.
- Python, Go and others: git history and decision records only, for now.

## License

MIT
