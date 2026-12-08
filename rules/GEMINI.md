# Global Engineering Rules

## 1. Upstream Dependency Workarounds (`TODO(<dep>-upgrade)`)

When implementing a monkey-patch, flag fallback, or local workaround for a bug in an external dependency (e.g. `three`, `vite`, `@types/*`):

1. **Tag it explicitly**: Add a `TODO(<pkg>-upgrade):` comment right above the workaround explaining:
   - What upstream bug is being worked around and which version is affected;
   - The upstream issue/PR URL (if any) and what native behavior should be restored once fixed.
2. **Audit on upgrade**: Whenever bumping a dependency in `package.json`, grep for `TODO(<pkg>-upgrade)` first, test whether the upstream fix has landed, and remove obsolete workarounds instead of leaving them behind.
