# 懒记 · LazyNote

用 Markdown 管理个人知识库：在 `notes/` 写笔记，在 `links.md` 粘贴网址。运行 `lazynote sync` 收藏、打标签、按年月归档并更新索引，再用 `lazynote web` 只读浏览。`drafts/` 由作者保管，LazyNote 不处理。

**整理与发布是两件事。** `sync` 不发布，但会把允许 AI 处理的新增或正文有变化的内容发给配置的模型，可能产生费用。`private: true` 只禁止公开，`ai: false` 才禁止 AI 处理。有效的 `config/publish.yml` 中 `exclude: []` 不排除任何路径，新增笔记和收藏摘要都可能在下次导出时公开。

## 安装

[通过 npm 安装](https://www.npmjs.com/package/lazynote)需要 Bun 1.4.2+：

```sh
npm install -g lazynote
lazynote -v
```

也可以使用内嵌运行时和前端的 GitHub Release 原生包，或从源码安装：

```sh
git clone https://github.com/surfwei/lazynote.git
cd lazynote
bun install --frozen-lockfile
bun run build
bun link
```

详见[安装与升级](docs/usage.md#1-首次安装)。从 1.x 升级请先[备份并核对迁移范围](docs/usage.md#从-1x-升级)，不要直接在旧工作区运行 `sync` 或部署。

## 使用

在源码目录之外的空目录试用。下面这篇笔记既不公开也不发送给模型，无需密钥：

```sh
mkdir my-notes && cd my-notes
lazynote init
printf '%s\n' '---' 'private: true' 'ai: false' '---' '# 第一篇笔记' '今天想记下的事。' > notes/第一篇笔记.md
lazynote sync
lazynote web --open
```

笔记移入 `notes/YYYY/MM/`，以 `created` 为准，缺失时取首次收录日期。网址每行一个，收藏先保存为 `links/标题.md`，归档时按首次收藏日期移入 `links/YYYY/MM/`。网址保存成功就算已收藏，不要求抓取或打标签成功。

### 命令参考

| 命令 | 用途 |
| --- | --- |
| `lazynote` / `lazynote --help` | 查看概览或命令帮助 |
| `lazynote init` | 补齐工作区、配置和 Pages 工作流，保留已有内容和自定义工作流 |
| `lazynote sync` | 处理网址 → 增量打标签 → 按年月移动笔记和收藏 → 更新索引及标签引用 |
| `lazynote link` | 只处理 `links.md` 的新网址并尝试抓取公开资料，不调用 AI，不自动重抓已有收藏 |
| `lazynote tag 文件.md` | 只为指定笔记或收藏重新生成标签，即使正文未变；遵守 AI 权限与标签锁，不移动文件 |
| `lazynote archive` | 只在本地按年月归档，不联网、不调用 AI、不消费 `links.md` |
| `lazynote taxonomy` / `lazynote tags` | 查看共享标签词典或标签引用；另有候选、检查、改名、合并及别名规范化操作 |
| `lazynote web` / `lazynote setting` | 分别启动本机只读阅读页和受保护的设置中心；可加 `--open` 或 `--port 端口` |
| `lazynote check` / `lazynote migrate` | 只读检查工作区或预览旧版迁移；迁移需另加 `--apply` |
| `lazynote publish 公开检出目录 --preview` | 预览公开范围；去掉 `--preview` 才导出，不提交、不推送 |
| `lazynote -v` / `lazynote update` | 查看版本或只更新 LazyNote；源码链接安装需自行更新并构建 |

[使用指南](docs/usage.md)涵盖模型配置、隐私、标签治理、阅读和 [GitHub Pages 发布](docs/usage.md#公开发布到-github-pages)。[工作流与失败保护](docs/workflow-discussion.md)说明各步骤的取舍。

## 开发检查

```sh
bun run check
bash .github/scripts/smoke.sh
```

`check` 执行 ESLint（含 JSDoc）和 Bun 前端构建。CI 随后在临时目录用禁用 AI 的笔记检查 CLI 归档、整理和发布预览，不请求网址或上传内容。测试套件另行运行：先 `bun run build`，再 `bun run test`；网页测试读取真实构建产物。Vite 仅供 Vitest 使用。

## 发行

`bun run release:binary` 构建前端，使用 [Bun 独立可执行文件](https://bun.sh/docs/compiler/executables#embed-directories)嵌入运行时、前端和静态导出资源，将本机平台的可执行文件、`.tar.gz` 及 `.sha256` 输出到 `release/`。

[Release 工作流](.github/workflows/release.yml)由推送版本标签或手动指定已有标签触发，要求标签为 `v` 加 `package.json` 的版本号。macOS arm64 与 Linux x64 分别运行 ESLint、构建并试运行解包后的 CLI。校验后向当前仓库的 GitHub Release 上传归档和 `SHA256SUMS`。npm 作业通过 `prepack` 构建前端，安装打包结果验证 CLI，再用 OIDC 发布同一份包。

发行前需允许 GitHub Release 写入，并在 npm 为 `lazynote` 配置实际仓库、`release.yml` 和 `npm` environment 对应的 trusted publisher。工作流配置不代表已发布；若 registry 返回 `0.0.0-stage`，请检查 `npm stage list lazynote` 和账号的 Staged Packages，核对批准后再确认可安装版本。

## 技术约束

- Bun 1.4.2+、JavaScript 与 JSDoc。ESLint 校验声明、函数和回调文档；没有 TypeScript 编译步骤。
- Vue 3、Pinia、Vue Router，Bun 原生构建配合 `@vue/compiler-sfc`、原生 CSS 和静态 Carbon 图标。基础组件、布局与业务分层；列表和独立阅读路由共享主滚动区。通用处理用 xe-utils，日期用 dayjs，交互钩子用 vue-hooks-plus。
- Axios 请求集中在 `api/modules/*.api.js`，统一返回 `{ code, data, message }`。阅读服务只读，设置中心独立授权。
- 阅读页由 markdown-it 解析、DOMPurify 清理，代码仅显式高亮。Mermaid 本机按需加载、严格模式渲染并再次清理 SVG；`bun scripts/vendor-mermaid.js` 按记录的版本与摘要获取发行版。公开文章使用无脚本解析与 Readability 提取结构化 Markdown，不由模型改写。

## 维护者与贡献

维护者：[@surfwei](https://github.com/surfwei)。请在 [Issues](https://github.com/surfwei/lazynote/issues) 提供版本、复现命令、预期与实际结果，不要附上 `.env` 或私人内容。提交改动前请完成[开发检查](#开发检查)并验证受影响的命令或网页操作。

## 许可证

仓库未声明 LazyNote 自身的许可证。随项目分发的字体分别遵循 [IBM Plex Sans 许可证](public/IBM-Plex-LICENSE.txt)和 [IBM Plex Mono 许可证](public/IBM-Plex-Mono-LICENSE.txt)，不代表项目代码的授权条款。
