# machinefish

Self-hosted control plane and IDE for running AI coding agents, terminals,
builds and tests across many machines. Plan (local only): `docs/PLAN.md`. UI reference (local only):
`design/ide-mockup.html`.

## Code size

Keep changes as small as possible in lines of code.
- Make the smallest change that fully solves the problem. Don't touch unrelated code.
- No speculative abstractions, options or extension points; add them at the second real use.
- Prefer the standard library and existing helpers over new code or dependencies.
- Delete dead code and stale comments. Comments explain *why*, not *what*.
- Never trade clarity for brevity. A smaller diff that does the same job wins review.

## Code style

- `pnpm format` before committing; `pnpm lint`, `pnpm typecheck` and `pnpm build` must pass (CI runs them).
- Styles: raw colors, sizes, spacing, radii and fonts live only in `apps/web/src/styles/tokens.css`.
  Components use `var(--token)` and a co-located `Component.module.css`. No inline styles.
- Fix lint findings (especially accessibility) instead of disabling rules.

## Branches and PRs

- Never commit or push to `main`. Every change goes on a branch
  (`feat/…`, `fix/…`, `docs/…`, `chore/…`) and lands through a PR.
- Keep PRs small and focused on one change. Run typecheck, lint and tests first.
- Review every PR (`/code-review`) before merging; fix findings on the branch.

## What never gets pushed

- Design docs, mockups, plans, notes (`docs/`, `design/`, `notes/`): local only.
- Unfinished or unpolished work: only reviewed, working code goes in a PR.
- Temp, scratch, log and build files.
- Secrets or personal data: tokens, keys, `.env` files, emails, hostnames, IPs.
- Check `git status` and the full diff before every commit. Never `git add -A`
  blindly or force-add an ignored file.

## Commits

- Authored by the repository owner. Never add AI attribution of any kind
  (`Co-Authored-By`, `Claude-Session`, "Generated with", …) to commits or PRs.
- Conventional Commits: `type(scope): summary`. Types: `feat`, `fix`, `docs`,
  `refactor`, `perf`, `test`, `build`, `ci`, `chore`. Scopes: `hub`, `agent`,
  `web`, `protocol`, `desktop`, `docs`.
- Summary: imperative, lowercase, no period, 72 characters or fewer.
- Body when non-trivial: wrap at 72, explain *why* and trade-offs.
- One logical change per commit.

## PRs

- Title in the same format. Description: what, why, how it was tested, follow-ups.
