# 本地任务管理

- 每个功能的规格存放在 `.scratch/<feature>/spec.md`。
- 每个任务单独存放在 `.scratch/<feature>/issues/<NN>-<slug>.md`，从 `01` 起按依赖顺序编号。
- 任务记录交付行为、验收标准、`Blocked by:` 和 `Status:`；状态使用 `triage-labels.md` 中的中文标签。
- 发布规格或任务即创建对应文件；获取任务即读取对应文件。任务讨论追加到文件末尾的 `## Comments`。
- 确认任务划分后再发布，按阻塞关系选择可开始的任务。
