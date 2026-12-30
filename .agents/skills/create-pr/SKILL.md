---
name: create-pr
description: >-
  Creates a Pull Request targeting main from a feature/fix branch using the `pr`
  template/guidance, verifies CI checks, and dispatches an independent `code-review`
  to a separate subagent in a fresh context window before returning the PR to the user.
  Use whenever creating or submitting a Pull Request.
metadata:
  credits:
    skill: show-me
    author: Dex Horthy
    organisation: Humanlayer
    url: 'https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md'
---

# Create & Review Pull Request Skill

Use this workflow whenever creating a Pull Request so every PR is verified, formatted using the [`pr`](../pr/SKILL.md) template, and independently reviewed using [`code-review`](../code-review/SKILL.md) in a separate agent and context window before being handed back to the user.

## Steps

1. **Verify branch state (never push directly to `main`)**
   - Confirm the current branch is not `main` (`git branch --show-current`). If currently on `main`, create and switch to a descriptive branch first (e.g., `git checkout -b feat/...`, `fix/...`, or `chore/...`).
   - Ensure all intended changes are committed cleanly with clear commit messages and no unintended/untracked artifacts.

2. **Run local verification**
   - Run the full verification suite before pushing:
     ```bash
     npm run check && npm run build:web
     ```
   - Do not open or update a PR with failing lint, formatting, typecheck, tests, or web build.

3. **Push branch and create the PR (using the `pr` body template)**
   - Push the branch to `origin`:
     ```bash
     git push -u origin HEAD
     ```
   - Write the PR body using the [`pr`](../pr/SKILL.md) template and section guidance reproduced below, then create the PR targeting `main`:
     ```bash
     gh pr create --base main --title "<concise title>" --body "<body using template below>"
     ```
   - Capture the PR number and URL.

4. **Confirm CI checks**
   - Wait for / verify CI status on the PR:
     ```bash
     gh pr checks --watch
     ```
     (Or inspect recent runs with `gh run list --limit 3` if needed.)
   - If CI fails, diagnose, fix on the branch, re-run local verification, and push before proceeding.

5. **Independent PR review via `code-review` in a separate agent & context window**
   - Launch a separate subagent (`invoke_subagent`) with a fresh context window (e.g., `TypeName: "self"` or `"research"`, `Role: "PR Code Reviewer"`) to run the [`code-review`](../code-review/SKILL.md) skill against fixed point `main` (or `origin/main`).
   - The reviewer must evaluate the PR along both axes defined in `code-review`:
     - **Standards**: documented repo standards (`AGENTS.md`, `GLOSSARY.md`, etc.) + the Fowler code-smell baseline.
     - **Spec**: faithfulness to the originating issue/spec/request (or note "no spec available" if none exists).
   - If the reviewer reports blocking issues, bugs, or standards/spec failures, fix them on the branch, re-run `npm run check && npm run build:web`, push the fixes, re-confirm CI, and have the reviewer re-verify.

6. **Return to the user**
   - Return the PR URL, CI status, and a concise summary of the independent `code-review` outcome.

---

## PR Body Template & Guidance (from `pr` skill)

Use this template for writing the PR body:

```markdown
## Summary

<diagram, diff-sketch, or tree>

## Evidence

- **Before:** <screenshot/output/failing test run>
  **After:** <screenshot/output/passing test run>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one-word description>

<optional: potential ramifications of merge>
```

## Sections

Skip all preambles and keep prose brief. Use the user's domain language from `GLOSSARY.md`.

### Summary

Pick the smallest view that makes the key point clear.

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Show UI structure as a component tree, including state and module boundaries that matter:

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
src/
├── commands/       # parses user actions
├── sessions/       # owns session state
└── transport/      # sends API requests
```

- Show component interaction, control flow, or data flow with Mermaid:

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff shape to the topic.

For a component change:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

For a file-layout change:

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

For a call-tree or call-stack change:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

For a state or control-flow change:

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block when most of it is new, when omitted context would hide ownership or order, or when the user needs a copyable target shape:

```ts
function expandSkill(command: string): string {
  const skillName = command.slice(1);
  return `use the ${skillName} skill`;
}
```

#### Guidance

Place each visual next to the short text it supports. Keep only the calls, files, props, states, and boundaries needed to answer the user's current question or the options to resolve the current discussion point.

You may use one of these, you may use several, it is unlikely you will use all of them. Use your judgement and don't overwhelm the user.

### Evidence

Concrete evidence that the change works. Show a before and after.

Screenshots are S-tier - when the environment is set up for it and the change is visual.

Execution-based evidence is A-tier. Test results, console output. Show the exact test that now fails and passes, using pseudocode.

### Merge Danger

Describe whether it's a one-way or two-way door. You can walk back through two-way doors, but not one-way doors. A PR that is cheap to roll back is lower risk. Changes that involve destructive actions or hard-to-reverse decisions are one-way doors.

The blast radius is the potential impact or scope of the changes introduced by this PR. Consider all possibilities. Examples are layout shift, breakages for consumers, mobile responsiveness, etc.
