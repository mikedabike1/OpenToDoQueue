# AGENTS.md

- **Branch & PR workflow (default)**: Do not commit or push directly to `main` unless the user explicitly asks you to. By default, create a new branch off `main` (e.g. `feat/...`, `fix/...`, `chore/...`), commit your finished work there, and create a Pull Request targeting `main`.
- **PR creation & independent review**: All Pull Requests MUST be created using the `create-pr` skill ([`.agents/skills/create-pr/SKILL.md`](./.agents/skills/create-pr/SKILL.md)) with the [`pr`](./.agents/skills/pr/SKILL.md) template, and MUST be reviewed using the [`code-review`](./.agents/skills/code-review/SKILL.md) skill by a separate agent in a separate context window (`invoke_subagent`) before returning the PR link to the user.
- Install dependencies with `npm ci --legacy-peer-deps` (required to match CI).
- Verify changes with `npm run check && npm run build:web` before pushing (`npm test` alone skips ESLint, Prettier, TypeScript, and the Vite build).
- When modifying Work Item fields, filters, adapters, or architecture, use the canonical terms in [`GLOSSARY.md`](./GLOSSARY.md).
- After pushing a branch or opening a PR, confirm CI passes via `gh pr checks` (or `gh run list --limit 3`).
