# 第三方依赖 Workaround 标记（`TODO(<pkg>-upgrade)`）

在代码中为外部依赖（如 `three`、`vite`、`@types/*` 等）的 Bug 编写 Monkey-Patch、标志位降级或局部绕过方案时：

1. **显式打标**：在绕过代码正上方添加 `TODO(<pkg>-upgrade):` 注释，写明：
   - 绕过的具体上游 Bug 及受影响的版本号；
   - 对应的上游 Issue/PR 链接（如有），以及修复后应恢复的原生行为。
2. **升级时审计清理**：每次在 `package.json` 中升级依赖版本时，先全局检索 `TODO(<pkg>-upgrade)`，验证上游是否已修复并及时移除过期 Workaround，避免遗留技术债。
