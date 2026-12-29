# Repo skills

For repo-specific translations of commands in vendored skills, see `.ruler/OVERRIDES.md` from the repository root. The generated agent instructions also include these overrides.

`inventory.json` has one entry per skill: why it exists, who owns it, what loads it and when to review it. It also holds the ceiling on Markdown lines in this folder. `scripts/ruler-skills.test.mjs` checks both.

- **Add a skill:** add its entry, raise `ceiling.lines`, and say why in `ceiling.reason`. `consumer` is the skill that names it, or `task: …` when a `.ruler/*.md` file does. Pin a copied skill as `docs/agent-skill-sources.md` describes.
- **Edit one:** cut as much as you add, or raise the ceiling as above.
- **Remove one:** delete its folder and entry, its pin and every mention outside copied skills. Fix the tests in `scripts/vendored-skills.test.mjs` that count or name it, then run `pnpm skills:prune`. `docs/agent-skill-sources.md` has the steps for a whole set.
- **New project from this template:** set your own `usageWindow`, owners and review dates.
- **Unused skills:** `pnpm skills:usage` counts the "Skills loaded:" lines of pull requests merged in `usageWindow`. When it ends, remove each unused skill or give it a `keep` reason.

After any of these, run `pnpm ruler:apply`.
