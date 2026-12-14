# 懒记 · LazyNote

在 `notes/` 自由组织 Markdown，`drafts/` 写博客，`links.md` 记网址。执行 `lazynote sync` 整理，再用 `lazynote web` 只读浏览。管理配置需单独启动 `lazynote setting`。

**公开范围改变：** 有效的 `config/publish.yml` 中 `exclude: []` 表示不排除任何内容。新增笔记、博客和收藏可能随下一次导出公开。敏感文稿请标记 `private: true`，并在发布前核对整份原文、附件和预览范围。

## 目录

- [背景](#背景)
- [安装](#安装)
- [使用](#使用)
- [开发检查](#开发检查)、[发行](#发行)与[技术约束](#技术约束)
- [维护者](#维护者)
- [如何贡献](#如何贡献)
- [许可证](#许可证)

## 背景

LazyNote 把 Markdown 文件当作原件：不启动服务也能写笔记，需要找回内容时，再按目录、标签或全文搜索。整理、阅读和公开发布是独立操作；一次 `sync` 不会发布内容。详见[工作流与失败保护](docs/workflow-discussion.md)。

## 安装

使用 [npm 包](https://www.npmjs.com/package/lazynote)或源码都需要 Bun 1.4.2 或更高版本。通过 npm 安装无需开发依赖：

```sh
npm install -g lazynote
lazynote -v
```

从源码安装：

```sh
git clone https://github.com/surfwei/lazynote.git
cd lazynote
bun install --frozen-lockfile
bun run build
bun link
```

mise 安装依赖对应平台的 GitHub Release 资产。原生发行包内含运行时与前端，无需另装 Bun；版本固定方式见[使用指南](docs/usage.md#1-首次安装)。

## 使用

在独立的内容目录中开始，不要在源码目录内初始化：

```sh
mkdir my-notes
cd my-notes
lazynote init
printf '# 第一篇笔记\n\n今天想记下的事。\n' > notes/第一篇笔记.md
lazynote web --open
```

网页只读。要整理网址或生成标签，先按[使用指南](docs/usage.md)配置模型。内容和 `.env` 默认属于工作区，不随软件安装。

### 命令参考

- `lazynote init [--template]`：补齐目录、入口、分组配置、说明、GitHub Pages 工作流 `.github/workflows/pages.yml` 和发布黑名单 `config/publish.yml`。可选模板只为缺失的分类文件填入基础分类。保留自定义工作流、排除规则和密钥。初始化不发布，切勿把私人工作区直接推到公开仓库。
- `lazynote migrate`：先看旧工作区差异，有备份后用 `--apply` 迁移。不会移动已有归档。
- `lazynote`：查看工作区与常用命令。`sync` 从当前目录向上找到最近的工作区，显式 `LAZYNOTE_ROOT` 优先。整理待收藏入口、刷新本地文件及标签引用；部分失败保留成功项并以非零状态退出。不自动归档草稿、批量发送笔记或发布。
- `lazynote add [网址] [--now]`：无网址时读剪贴板。默认只记录，`--now` 只整理这条网址。也可安装 [Chrome 快捷记录扩展](extension/README.md)，指定工作区后用快捷键记录当前页。
- `lazynote link`：公开元信息、主题标签及文章所需正文全部成功后才保存新收藏并清理入口；教程体系、工具、视频和待识别资源不要求正文。失败报告 `failed`、计入未完成，URL 留在 `links.md`，重新运行即可再试。
- `lazynote link --retry`：补全已有收藏中未成功的元信息、文章正文和标签，不重复收录或重做成功阶段；失败不覆盖原文件和索引，成功才提交补全结果。
- `lazynote link --refresh 文件.md`：仅重新获取指定已收藏文章的正文，不调用 AI。替换前保留完整旧文件历史，保留路径、首次归档日期、标签和自定义元数据；失败不改旧正文，正文变化后标签待更新不取消既有收藏。
- `lazynote tag 文件`：按词典生成主分类和主题标签，保留手工标签、正文与自定义元数据。`--drafts`、`--missing` 或 `--outdated` 先预览批量范围。文件可用路径或唯一文件名，重名请指定完整相对路径。
- `lazynote taxonomy`、`tags`、`tags pending`、`tags check`：查看分类、标签引用、候选与质量问题。`tags merge`、`rename`、`normalize` 先预览再应用。
- `lazynote blog 文件 [--tag]`：保存至 `blogs/年/月/原文件名.md`，草稿成功后才移走，独立笔记保留原件。仅显式 `--tag` 先调用分类流程。
- `lazynote archive`：仅刷新已归档文章的本地正文与标签；不收录新入口、不联网、不依赖模型配置。
- `lazynote web`、`lazynote setting`：分别启动只读网页与受保护的设置中心。默认从 4310、4320 起顺延，`--port` 优先于配置；复用同工作区同类实例。只有 `--open` 自动打开浏览器。不要分享设置中心访问链接。
- `lazynote check`：只读检查内容、索引、词典和附件，先查看证据再决定是否修复。
- `lazynote publish <checkout> --preview`：核对黑名单过滤后的笔记、博客及收藏。去掉 `--preview` 后导出至独立检出，不提交、不推送。收藏只发布标题、标签和原始网址。详见[发布指南](docs/usage.md#公开发布到-github-pages)。
- `lazynote -v` / `lazynote --version`：显示 LazyNote 自身版本，不初始化内容目录。
- `lazynote update`：仅更新当前安装渠道中的 LazyNote 自身，不更新 Bun、mise、npm 或其他工具；源码链接安装需自行更新源码并重新构建。

所有入口清理均先保存成功再移除，无法持久化或安全校验失败时保留原文。新收藏要求 `metadataStatus=saved`、`tagStatus=tagged`，且仅 `article` 还要求 `collectionStatus=saved`；`unknown` 只表示类型不确定，本身不是失败。任一必要阶段失败均不发布新归档或索引记录。

### 网页阅读

本机默认综合首页，笔记、博客与收藏使用 `#/notes`、`#/blogs`、`#/links`。通过全局搜索、目录、主题或时间找回内容。阅读返回恢复列表筛选、滚动与焦点；浏览器刷新重置筛选。公开站点复用本机的侧栏、卡片、表格、搜索和阅读界面，从博客首页开始，使用可直接访问的静态地址。升级后需重新导出并部署，已有站点不会自动改变。

旧版待办命令和 Habitica 同步已移除，没有迁移步骤。LazyNote 不会因移除此功能而删除或修改已有 `todos.md`、`dones/` 或 Habitica 账号数据；博客正文中的 Markdown 清单仍可只读显示。

网页标签页使用透明底的困困小脸与小 Z 图标，自动适配深浅色主题；SVG 源文件位于 `src/client/assets/favicon.svg`，构建时内联到页面，不发起额外图片请求，也不放宽图片安全策略。

列表每页 24 条，顶部与底部提供首页、上一页、下一页和末页。关键词、标签、日期或状态筛选改变时回到第一页；各分类独立保留页码，阅读返回恢复当前页。刷新数据导致页数减少时落到最后一个有效页；浏览器刷新重置页码和筛选。

工作台提供继续阅读、最近收录和常用主题。桌面可将贴边导航收为图标，窄屏从顶栏打开导航。笔记默认目录树，博客默认卡片，收藏和探索默认表格。各列表可切换卡片、表格，按首次收录、最近更新或标题排序。侧栏、视图、排序和外观偏好在本机浏览器按工作区保存。

列表内搜索即时生效。打开“筛选”可预览匹配数，选择“查看 N 条结果”后才应用；取消不改变列表。多个标签需全部满足。条件条可直接移除已选项。点击记录上的标签进入跨类型主题页，不改变原列表筛选。

阅读时，左侧是进入时的完整结果，可跨页连续阅读；右侧是文章目录，随正文滚动定位。窄屏按需打开两侧面板。可切换专注模式，在更多菜单调整字号、行宽或从头阅读。与标题相同的首个正文标题仅在展示时去重。

## 开发检查

```sh
bun run check
```

该命令执行 ESLint（含 JSDoc 校验）和 Bun 原生前端构建。CI 使用相同命令，不自动运行测试。项目没有 TypeScript 编译步骤。

需要时可手动运行 `bun run test`；网页测试使用真实构建产物，先执行 `bun run build`。Vite 只供 Vitest 使用，不承担前端构建。

## 发行

`bun run release:binary` 先构建前端，再使用 [Bun 独立可执行文件编译器](https://bun.sh/docs/compiler/executables#embed-directories)（`compile.assets` 等价于 `--asset dist`）嵌入完整只读前端。正文解析不再依赖 jsdom 的浏览器模拟环境、样式表或同步 XHR worker，因此不再修改第三方源码来嵌入这些资源。原生执行文件、按主机系统与架构命名的 `.tar.gz` 和对应 `.sha256` 输出到 `release/`。该目录不是内容目录，也不会进入 npm 包。

`.github/workflows/release.yml` 接受版本标签或手工指定已有标签，要求标签严格等于 `v` 加 `package.json` 版本；在 macOS arm64、Linux x64 分别执行 ESLint、编译并核对归档中的可执行文件版本，不运行测试套件。流程向当前 workflow 所属仓库上传归档及 `SHA256SUMS`，最后用 npm OIDC 发布。仓库所有者从 workflow 的真实仓库上下文获得，不写死 GitHub 地址。npm 发布前 `prepack` 构建前端；消费者安装仅需生产依赖与 Bun，无运行时 Vite。

运行 workflow 前必须先建立真实远程仓库与版本标签、允许 GitHub Release 写入，并在 npm 为 `lazynote` 配置当前仓库、`release.yml` 和 `npm` environment 对应的 trusted publisher。首次发布也可由包所有者在本地使用已登录的 npm 执行 `npm publish --access public`；`prepack` 会先构建前端。npm 若提示仍在处理或 registry 返回 `0.0.0-stage`，不要将上传成功当作正式版本可安装；检查账号的 Staged Packages 和 `npm stage list lazynote`，有待批准版本时核对内容并批准，再从 registry 安装验证。workflow 文件本身不代表 GitHub Release 或 npm 发布成功。

## 技术约束

- Vue 3 + Pinia + Vue Router；`App.vue` 定义布局与唯一主滚动区，`components/base/` 放基础组件，`features/workspace/` 放卡片与阅读业务，不跨业务功能引用。
- Bun 原生打包与 Vue 官方 `@vue/compiler-sfc` 编译单文件组件，保留 `script setup`、模板和样式语义；原生 CSS 取代 Tailwind 的构建转换，静态 Carbon 图标取代 UnoCSS 与全量图标数据包。
- 图标语义映射集中在 `src/client/icons.js`，仅携带应用使用的静态图标；不依赖内容目录中的图标包，也不额外启动文件扫描监听。
- 通用数据处理使用 xe-utils，日期使用 dayjs，交互与定时钩子使用 vue-hooks-plus。
- Markdown 由 markdown-it 解析并经 DOMPurify 清理；highlight.js 仅打包显式注册的常用语言，不自动猜测语言。完整 Mermaid 浏览器发行版位于 `public/vendor/mermaid.min.js`，按需从本机加载，不删减图表类型；版本、SHA256 和许可证随源码保留。`bun scripts/vendor-mermaid.js` 可按记录的版本与摘要重新获取发行版，临时依赖用后即删，不进入项目依赖图。严格模式不绑定源文回调，SVG 再次清理；浏览器策略禁止外部脚本、网络图片和图表联网，不使用 CDN 或远程渲染服务。
- 公开文章使用编码探测、HTML5／XML 标准解析与无脚本 linkedom DOM，经 Readability 提取后以结构化 Markdown 保存：保留标题、列表、引用、代码缩进与语言、表格及安全链接；不是纯文本转储，也不由模型重写。保留 BOM、HTTP／meta 编码处理、HTML 错误恢复和 XHTML 严格校验。相对引用解析为来源网址，图片仅保留引用，不自动下载。支持 GitHub README 的标题包裹结构及含徽章的简介区，忽略没有文字的标题永久链接。
- Axios 请求集中在 `api/modules/*.api.js`，统一响应为 `{ code, data, message }`：成功 `code: 0`，失败使用 HTTP 状态码。阅读服务只读；设置中心独立监听，仅接受当前实例授权的管理操作。
- 固定视口应用壳，列表与阅读页共用一个主滚动区。桌面阅读收窄正文行长，窄屏纸面铺满可用宽度；路由在内存中恢复列表滚动与卡片焦点。单篇续读位置、最近阅读和搜索历史按工作区隔离在本机浏览器，不使用阅读弹窗或背景滚动锁。
- 列表在完整匹配结果上分页，每页最多渲染 24 张响应式卡片，不再叠加虚拟列表。主滚动区关闭浏览器自动锚定，由路由负责返回位置。
- 首屏使用与卡片网格匹配的加载骨架，跟随容器列数；刷新和请求失败保留旧数据与滚动上下文。慢请求提供进度语义、重试和取消入口。
- 局部加载与通知分别使用 800、1400 层级；主题日期面板使用原生 popover 顶层承载自定义日历，不调用系统日期选择器，不使用 9999 兜底。
- 所有 JavaScript／Vue 脚本声明使用 JSDoc 描述类型；函数、方法与回调说明职责、参数、返回值和异常，共享结构集中定义。

永久测试围绕只读 HTTP 限制、源文件修订、Markdown 原文历史、文章改名、锁恢复、主题标签校验（中文主题与标准技术名）、公开地址限制，以及独立命令的日期归档、幂等与失败保护。隔离模型响应夹具只证明接口与流程，不代表真实模型质量已通过验收。

阅读与设置采用 Carbon 黑顶栏、分层灰白表面与蓝色重点，支持跟随系统或固定明暗。随应用提供 [IBM Plex Sans](public/IBM-Plex-LICENSE.txt) 与 [Mono](public/IBM-Plex-Mono-LICENSE.txt)，中文使用本机无衬线字体。日期范围完成后同时提交两端；取消不改筛选。文章地址 `#/record/:id` 可直接打开或刷新；有效 YAML 文件头不混入正文。宽内容局部滚动，图表出错保留源码。

字号基准为 18px：阅读正文 18px、收藏／博客卡片标题 20px、辅助信息与代码块至少 14px，日期格 15px、图表文字 16px。仅在搜索时展示命中片段，卡片随内容增高，标题完整换行。

标签在卡片、表格与阅读页统一为主题链接，当前列表筛选标签高亮。全部标签直接展示、自动换行，不省略、不折叠为 `+N`。

收藏阅读页优先呈现简介与正文，不再重复插入“文章正文”标题；来源文件、重新获取命令和标签维护说明放在文末可展开的“来源与维护信息”，失败状态仍可见。窄屏表格不强行拆开参数名和短代码值，宽代码与表格各自在局部滚动。

## 维护者

[@surfwei](https://github.com/surfwei)

## 如何贡献

在 [Issues](https://github.com/surfwei/lazynote/issues) 报告问题时，请附上 `lazynote -v`、复现命令、预期与实际结果，不要附上 `.env` 或私人笔记。提交代码改动前，运行[开发检查](#开发检查)并验证受影响的命令或网页操作。

## 许可证

仓库未声明 LazyNote 自身的许可证。随项目分发的字体分别遵循 [IBM Plex Sans 许可证](public/IBM-Plex-LICENSE.txt)和 [IBM Plex Mono 许可证](public/IBM-Plex-Mono-LICENSE.txt)；它们不代表项目代码的授权条款。
