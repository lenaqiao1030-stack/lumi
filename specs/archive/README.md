# 已归档的 spec

这里是代码已经实现并合并的 spec,保留作为当初的约定记录,不再修改。

- 自动派活只读 specs/ 顶层的文件,这里的 spec 不会再被派活。
- 收进来的条件:实现 PR 已合并,并且没有还没实现的 spec 依赖它。
- 正在做和待做的 spec 在 specs/ 顶层;产品与技术设计见 docs/design/prd.md 和 docs/design/tech.md。
- 例外:AUTO-01 与 AUTO-03 留在 specs/ 顶层,因为它们的附录是派活脚本在用的指令模板,tests/auto-loop 的测试会直接读取。
- 2026-12-10:P-02 在 P-03 的实现(#83)合并后收进来。
