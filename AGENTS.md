# skills Repository Guidelines

## Deployment & Sync (Unique Entry Point)
- When asked to **deploy, install, or sync skills/rules** in this repository, always run `.\sync-skills.ps1` from the repo root (use `.\sync-skills.ps1 -DryRun` to preview).
- Do **not** manually copy skill folders or create junctions by hand.
- If `agent-skills/` is empty on a fresh clone, run `git submodule update --init` before running `.\sync-skills.ps1`.
- If `.\sync-skills.ps1` reports `[SKIP]` on an existing physical directory under `~/.agents/skills/`, ask the user before deleting it to replace with a junction.

## Structure & Maintenance
- `skills/` holds self-authored skills (each directory must contain `SKILL.md`).
- `agent-skills/` is an upstream git submodule (`addyosmani/agent-skills`). Never edit files inside `agent-skills/` directly.
- `sync-skills.ps1` (`$EnabledSkills`) is the single source of truth for which skills are enabled and synced to both `~/.agents/skills/` (NTFS junctions) and `~/.gemini/antigravity/skills/` (`robocopy /MIR` mirrors).
- `rules/AGENTS.md` is the **global user rules source** (distributed to `~/.gemini/GEMINI.md` and `~/.zcode/AGENTS.md` by `.\sync-skills.ps1`). Do not confuse it with this repository-level `AGENTS.md`.
- After modifying `skills/`, `rules/`, or `$EnabledSkills`, run `.\sync-skills.ps1` so the mirrored AGY copies and global rules stay in sync.
