# 懒记 · LazyNote

只维护两个 Markdown 入口，文章自己命名。按需分别生成中文主题标签、按时间归档；本机网页用于只读卡片浏览、搜索和筛选。

## 使用

完整步骤见 **[使用指南](docs/usage.md)**：首次安装、模型配置、记录格式、自动标签、归档位置、网页操作与故障处理。

后续 todo／inbox／blog 工作流的已确认规则与待讨论项见 **[工作流讨论记录](docs/workflow-discussion.md)**；讨论尚未完成，该文档不代表功能已经实现。

三种安装渠道：源码使用 Bun 1.4.2+，执行 `bun install --frozen-lockfile`、`bun run build`、`bun link`；npm 发行包同样需要 Bun 1.4.2+，但不需要开发依赖；mise 的 GitHub 发行包是包含运行时与前端的原生可执行文件，不需要另装 Bun。内容和 `.env` 默认属于调用时的当前目录；网页只服务安装包自己的构建产物，不暴露源码或内容目录。

当前仅有本地 Bun-link 源码安装，没有 Git remote、已发布的 npm 包或 GitHub Release；不能直接假定 `npm install -g lazynote` 或 mise 安装已可用。发布与安装的真实前置条件、`github:OWNER/lazynote` 中的 owner 以及配置版本固定规则见[使用指南](docs/usage.md#1-首次安装)。

- `lazynote init`：初始化当前内容目录；仅创建缺失的入口与内部目录，不覆盖已有内容、不调用模型。
- `lazynote tag`：获取所需收藏公开正文并生成中文主题标签，只更新索引，不写归档；需要模型配置。
- `lazynote archive`：只使用本地已有内容与标签按日期归档，不调用模型、不获取网页；无需模型配置，配置错误也不阻塞归档。
- `lazynote web`：启动只读网页，默认 http://127.0.0.1:5173 。
- `lazynote -v` / `lazynote --version`：显示 LazyNote 自身版本，不初始化内容目录。
- `lazynote update`：仅更新当前安装渠道中的 LazyNote 自身，不更新 Bun、mise、npm 或其他工具；源码链接安装需自行更新源码并重新构建。

内容与待办状态都在源文件中维护。两条命令各自增量执行，失败时重试对应阶段；网页保持只读。

## 开发检查

```sh
bun run check
```

该命令依次执行 ESLint、生产前端构建与 Vite-plus 测试。网页集成测试使用真实构建产物；单独运行测试前先执行 `bun run build`。CI 使用相同命令，不能跳过 JSDoc 校验。项目源码、组件和测试均为 JavaScript；没有 TypeScript 编译步骤。

可分别运行 `bun run test` 与 `bun run build`。测试由 Vite-plus 执行；不要使用 `bun test`，它会启动 Bun 内置测试运行器而不是项目的测试脚本。

## 发行

`bun run release:binary` 先构建前端，再使用 [Bun 独立可执行文件编译器](https://bun.sh/docs/compiler/executables#embed-directories)（`compile.assets` 等价于 `--asset dist`）嵌入只读前端与 jsdom 运行时资源。原生执行文件、按主机系统与架构命名的 `.tar.gz` 和对应 `.sha256` 输出到 `release/`。该目录不是内容目录，也不会进入 npm 包。

`.github/workflows/release.yml` 接受版本标签或手工指定已有标签，要求标签严格等于 `v` 加 `package.json` 版本；分别在 macOS arm64、Linux x64 原生 runner 检查和编译，再向当前 workflow 所属仓库上传归档及 `SHA256SUMS`，最后用 npm OIDC 发布。仓库所有者从 workflow 的真实仓库上下文获得，不写死 GitHub 地址。npm 发布前 `prepack` 构建前端；消费者安装仅需生产依赖与 Bun，无运行时 Vite。

运行 workflow 前必须先建立真实远程仓库与版本标签、允许 GitHub Release 写入，并在 npm 为 `lazynote` 配置当前仓库、`release.yml` 和 `npm` environment 对应的 trusted publisher。首次创建包可能需要包所有者先完成 npm 的人工初始化；本项目不会注册账号、上传代码或替你配置发布权限。当前没有实际执行发布，不将 workflow 文件视作发布成功证据。

## 技术约束

- Vue 3 + Pinia + Vue Router；`App.vue` 定义布局与唯一主滚动区，`components/base/` 放基础组件，`features/workspace/` 放卡片与阅读业务，不跨业务功能引用。
- Vite-plus + Bun；Tailwind CSS 负责原子样式，UnoCSS 仅生成 Carbon 图标。图标统一使用静态 `i-carbon-*` 类名，不引入图标组件库。
- Carbon 语义映射集中在 `src/client/icons.js`，UnoCSS 复用该映射生成 safelist，并从安装依赖显式加载 Carbon 数据；不依赖内容目录中的图标包，也不额外启动文件扫描监听，确保 Bun 网页命令可正常关闭。
- 通用数据处理使用 xe-utils，日期使用 dayjs，交互和虚拟列表使用 vue-hooks-plus。
- Axios 请求集中在 `api/modules/*.api.js`，统一响应为 `{ code, data, message }`：成功 `code: 0`，失败使用 HTTP 状态码。浏览器只能读取工作区。
- 固定视口应用壳，由布局层定义唯一主滚动区；路由统一管理内存中的滚动恢复。阅读层独立滚动并锁定背景，不将滚动位置存入 localStorage。
- 匹配结果超过 200 条时按响应式卡片行虚拟化，保留待办分组；小集合直接渲染。主滚动区关闭浏览器自动锚定，避免它与虚拟行偏移重复调整位置。
- 首屏使用柔和圆角卡片骨架；刷新和请求失败保留旧数据与滚动上下文。慢请求提供进度语义、重试和取消入口。
- 局部加载、阅读层与通知分别使用 800、1200、1400 层级，不使用 9999 兜底。
- 所有 JavaScript／Vue 脚本声明使用 JSDoc 描述类型；函数、方法与回调说明职责、参数、返回值和异常，共享结构集中定义。

永久测试围绕只读 HTTP 限制、源文件修订与待办状态读取、Markdown 原文历史、文章改名、锁恢复、中文标签校验、公开地址限制，以及独立命令的日期归档、幂等与失败保护。隔离模型响应夹具只证明接口与流程，不代表真实模型质量已通过验收。

界面保留白底墨黑、细灰线、卡片网格与独立阅读层。霞鹜文楷字体随项目本地打包，不依赖在线字体 CDN；许可见 [SIL Open Font License](public/LXGW-WenKai-GB-LICENSE.txt)。
