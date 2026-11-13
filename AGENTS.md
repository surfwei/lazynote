## Agent skills

### 使用规则

- 项目技能位于 `.agents/skills/<name>/SKILL.md`。使用前读取正文及该分支要求的引用文件，按实际步骤执行，不只引用技能名称。
- 用户点名技能时以它为入口；未点名时按下表加载匹配的参考技能。检查 frontmatter，`disable-model-invocation: true` 的入口只由用户调用。
- 技能示例适配本项目的 JavaScript / JSDoc 与现有工具链；工程约束和检查命令以 `README.md`、`package.json` 及相关配置为准。

### 按任务加载参考

| 触发场景                              | 技能                                    |
| ------------------------------------- | --------------------------------------- |
| 明确行为的测试先行实现或回归测试      | `tdd`                                   |
| 报错、错误结果、间歇故障或性能退化    | `diagnosing-bugs`                       |
| 模块接口、职责、依赖与可测试性设计    | `codebase-design`                       |
| 项目术语、领域关系、GLOSSARY 或 ADR   | `domain-modeling`                       |
| 设计问题需要可运行的逻辑或界面来验证  | `prototype`                             |
| 专题资料调研、官方文档与 API 事实研究 | `research`                              |
| 审查分支、PR 或实现改动               | `code-review`，先确定比较基线与规格来源 |
| 编写 PR 正文                          | `pr`                                    |
| 修改 AGENTS、技能或智能体阅读的文档   | `writing-for-agents`                    |

### 用户选择的流程入口

这些入口为手动调用；需要完整流程时向用户建议对应入口，步骤以各自 `SKILL.md` 为准：

- 入口不确定：`ask-matt`；仓库内需求访谈：`grill-with-docs`。
- 整理规格与拆票：`to-spec` → `to-tickets`；确认拆分后再发布任务。
- 单项实现：`implement`；整份规格按阻塞图实施：`implement-spec`。
- 外部原始问题分诊：`triage`；`to-tickets` 生成的任务直接按阻塞关系实施。
- 复盘开发环境：`retro`；跨目录、执行器或交给他人：`handoff`。

需求明确的小改动保持当前上下文，按匹配参考执行，不强制重新访谈、拆票或交接。技能调用与子代理报告都不能替代实际验收。

### Issue tracker

发布或领取本地 Markdown 任务前读取 `docs/agents/issue-tracker.md`，按其中的规格、任务与阻塞关系约定执行。

### Triage labels

写入开发任务状态前读取 `docs/agents/triage-labels.md`，使用固定中文状态；笔记主题标签不使用这套状态词汇。

### Domain docs

修改领域术语或行为前读取 `docs/agents/domain.md`，再按指针读取领域词汇与相关决策。

### 实施与验收

- 改代码前读取 `README.md` 的技术约束和对应功能规格；当前产品规格在 `.scratch/lazynote/spec.md`。
- 代码改动执行相关检查，并运行实际受影响的用户路径；界面修改验证桌面与窄屏，结论区分“已验证”与“未验证”。
- 整理、模型与文件归档验证使用隔离工作区；夹具只证明接口与流程，不代表真实模型鉴权或质量通过。
- 仅改文档时核验技能入口、相对路径和流程一致性，不启动应用或触发内容整理。
