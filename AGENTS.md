# AGENTS.md

- Install dependencies with `npm ci --legacy-peer-deps` (required to match CI).
- Verify changes with `npm run check && npm run build:web` before pushing (`npm test` alone skips ESLint, Prettier, TypeScript, and the Vite build).
- When modifying Work Item fields, filters, adapters, or architecture, use the canonical terms in [`GLOSSARY.md`](./GLOSSARY.md).
- After pushing to `main`, confirm CI passes via `gh run list --limit 3`.
