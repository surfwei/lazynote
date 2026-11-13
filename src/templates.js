/** Content-root guide; examples remain documentation rather than live intake.
 * @type {string}
 */
const workspaceReadme = `# 我的 LazyNote

这里只维护两个入口：todos.md 放待办，links.md 放待收藏网址。博客直接在本目录自己命名。

## 1. 待办：todos.md

日期分组表示截止日期；没有截止日期放在待安排。补充说明缩进写在任务下面。可在任务首行末尾手写空白分隔的标签，如 #工作 #菜大王；标签可选、支持多个，不调用 AI。

\`\`\`md
## 2026-12-01

- [ ] 给客户发送报价 #工作
  附上最新价格表。

## 待安排

- [ ] 整理书架 #个人
\`\`\`

把示例改成自己的任务，再运行：

\`\`\`sh
lazynote todo
\`\`\`

完成时在 todos.md 将 [ ] 改成 [x]，再运行 todo。任务、标签与说明成功归档到 dones/年/月/日.md 后才从入口移除；失败保留。不调用 AI。修改或删除标签会替换当前分类，不累积旧标签；网页可点击标签筛选未完成与完成历史。

标签仅识别首行末尾连续区；标签以字母、数字或下划线开头，其后可含字母、数字、下划线、点、加号、减号，大小写保留且区分，重复去重。不解析正文中间、网址片段、代码、转义与说明行；不能只写标签而没有任务内容，不需要「原记录日期／标签」说明行。

## 2. 收藏：links.md

每行只写一个真实 HTTP(S) 网址，不加标题、备注或分隔符：

\`\`\`text
https://example.com/article-a
https://example.com/article-b
\`\`\`

以上网址仅展示格式，请替换为自己的资源地址；支持教程入口、工具、视频与单篇文章。

\`\`\`sh
lazynote link
\`\`\`

公开元信息、主题标签及文章所需正文全部成功后，才将新收藏保存到 links/年/月/标题-标识.md 并清理入口。教程体系、工具、视频只保存链接与公开元信息；只有文章要求正文，不遍历章节、不下载视频、不绕过登录或付费墙。unknown 只表示类型不确定，本身不是失败，也不要求正文。元信息、文章正文或标签任一必要阶段失败（含未配置 AI），报告 failed、计入未完成，原 URL 留在 links.md；不发布新归档或索引记录，也不增加失败新项的缓存或暂存记录。排除原因后重新运行 lazynote link 即可再试，不会提示“已收藏 + WARN”。

\`\`\`sh
lazynote link --retry
\`\`\`

此命令补充已有收藏的未成功阶段，不重复收录或重做成功阶段，保留本地正文；必要阶段全部成功才提交补全，失败不覆盖原文件或索引，不取消已有收藏。已有收藏无需重新加入 links.md；失败新入口则直接重新运行 link，不依赖 --retry。资源识别不准时，在收藏 Markdown 文件头修改 resource_type（course、tool、video、article、unknown），再运行 archive 同步；改为 article 后可运行 link --retry 获取正文。不要修改 lazynote_id 或来源 url。

文章正文保存为结构化 Markdown，保留章节、列表、引用、代码缩进和语言、表格与安全链接，不由 AI 改写。已经存成纯文本的文章不会自动重新下载；可以显式指定一篇：

\`\`\`sh
lazynote link --refresh "links/年/月/文章-标识.md"
\`\`\`

替换示例为实际文件路径，阅读页文末“来源与维护信息”也能查看对应命令。此命令会替换正文标记内的内容，包含其中的本地修改；完整旧文件先保存到 .lazynote/history/，自定义元数据、标记外说明、身份、路径、首次日期和已有标签保留，不调用 AI。失败不覆盖旧正文；变化后标签标为待更新，不取消既有收藏。

## 3. 博客：任意文件名.md

例如新建“我的文章.md”：

\`\`\`md
# 我的文章

在这里写正文，可以继续补充章节。
\`\`\`

\`\`\`sh
# 可选：写作尚未完成时先生成标签
lazynote tag 我的文章.md

# 写完后归档；没有标签也可以
lazynote blog 我的文章.md
\`\`\`

tag 会把 title、created、updated、tags 写入文章顶部的 YAML 头部，不只保存在内部索引。保留已有标题、创建日期、摘要、封面和自定义字段；不生成摘要或封面，不改正文。重复执行复用已有成功标签，补齐缺失头部。

归档保存到 blogs/年/月/原文件名.md，成功后移走原稿；冲突不覆盖，失败保留。blog 不调用 AI。已归档文章可继续本地编辑，用 archive 刷新正文和索引标签。

## 4. 只读网页

\`\`\`sh
lazynote web
\`\`\`

网页每次启动由系统分配可用端口，实际本机地址以终端输出为准，每次启动可能改变。打开终端显示的地址并保持该终端运行，另开终端整理内容，完成后刷新网页。网页提供待办、收藏、博客三个独立页面以及已打标签草稿；不能编辑、勾选或执行整理。

在终端输出的本机地址后加上对应相对 hash，即为当前启动的分类地址：

- 待办：#/todos
- 收藏：#/links
- 博客：#/blogs

首页 /（#/）自动跳转到待办；可直接打开分类地址，F5 刷新保留当前分类，浏览器前进／后退可切换页面。各分类筛选在应用内切换和阅读返回时保留，但仅保存在内存，浏览器刷新后重置，不写入 localStorage。

点击卡片进入独立阅读页（#/record/记录标识）。“返回列表”在上一页为分类列表时后退，恢复原筛选、滚动位置与卡片焦点；直接打开或刷新阅读页后若没有列表历史，则按记录类型回到收藏（#/links）、博客（#/blogs）或待办（#/todos），记录不可用时回到待办。点击阅读页标签进入该分类的标签筛选结果。

## 5. 模型配置

只有 link 和 tag 的标签阶段需要模型；未配置、配置错误或调用失败会阻止新收藏，URL 留在 links.md，已有收藏不受影响。init 已在这个笔记项目创建 .env 模板；填写本目录的配置，不需要源码目录或源码项目的配置：

\`\`\`dotenv
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=填写服务商提供的模型名
OPENAI_API_KEY=填写自己的密钥
\`\`\`

不提交或分享密钥。init、todo、blog、archive 和浏览不需要模型。收藏及标签生成可能产生模型费用。

## 备份与安全

备份整个内容目录，包含 .lazynote/ 的索引与原文历史。不要手动修改程序生成的标识。重复 init 只补齐缺失文件，不覆盖已有文件；这些示例不会自动变成任务或收藏。
`

/** User-project settings are intentionally incomplete until the user supplies credentials.
 * @type {string}
 */
const workspaceEnv = `# LazyNote 笔记项目配置；在本目录运行 lazynote
# 填写服务商提供的 OpenAI 兼容接口、模型名及自己的密钥
# 不要提交或分享此文件；init 不会覆盖已有配置
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=
OPENAI_API_KEY=
`

export { workspaceEnv, workspaceReadme }
