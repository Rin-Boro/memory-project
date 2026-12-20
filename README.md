# memory-project

Project memory you don't have to write. It reads the code, the comments and the git history, and shows what it finds as a graph: why things are the way they are, which TODOs have run out, and where the data a user types in ends up.

```bash
npx memory-project              # what's in this project
npx memory-project graph        # open the graph in the browser
npx memory-project why src/cart.ts:42   # why is this line the way it is
npx memory-project recap        # what changed since you were last here
npx memory-project todo --check # fail when a TODO with a deadline has expired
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

## The graph

Five layers you switch on and off: architecture, knowledge, product, data, states. Click a node to see its file and line, why it's flagged, and everything it's connected to. `graph --export graph.html` saves one self-contained file to share.

Several repos at once: `npx memory-project graph ../web ../api`. A call the frontend makes is linked to the endpoint the other repo serves.

## Limits

- Product analysis knows Next.js (app and pages router), Express, Fastify, Hono, Nest and server actions, plus Prisma and Supabase. Everything else is shown as code and comments only.
- Personal data is found by column names, never by reading data. Treat it as a list to check, not a verdict.
- Python, Go and others: git history and decision records only, for now.

## License

MIT
