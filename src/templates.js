import { stringify } from 'yaml'
import { defaultSettings } from './settings.js'

/** Content-root guide; examples remain documentation rather than live intake.
 * @type {string}
 */
const workspaceReadme = `# 我的 LazyNote

在 notes/ 自由组织 Markdown 笔记，在 drafts/ 编写博客草稿，图片和附件放在 assets/。不需要预先写文件头。links.md 用来记录待收藏网址。执行 lazynote sync 统一整理，不自动归档草稿。

用 lazynote 查看概览，lazynote add 网址 只记录到 links.md。lazynote check 只读检查数据。lazynote setting 单独启动设置中心，请勿转发终端给出的授权地址。完整命令见 lazynote --help。

注意：新增笔记可能随下一次导出公开！私人笔记在 YAML 文件头标记 private: true，或在 config/publish.yml 的 exclude 列表中排除。博客和收藏仅逐行列入 publish.txt 后才有发布资格，草稿不公开。导出前审查原文和附件。

config/settings.yml 管理端口与阅读偏好，config/taxonomy.yml 管理分类和标签。首次初始化可用 lazynote init --template 添加基础分类；已有配置不会被覆盖。

## 1. 收藏：links.md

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

## 2. 博客：drafts/任意文件名.md

例如新建“我的文章.md”：

\`\`\`md
# 我的文章

在这里写正文，可以继续补充章节。
\`\`\`

\`\`\`sh
# 可选：写作尚未完成时先生成标签
lazynote tag drafts/我的文章.md

# 写完后归档；没有标签也可以
lazynote blog drafts/我的文章.md
\`\`\`

tag 会把 title、created、updated、tags 写入文章顶部的 YAML 头部，不只保存在内部索引。保留已有标题、创建日期、摘要、封面和自定义字段；不生成摘要或封面，不改正文。重复执行复用已有成功标签，补齐缺失头部。

归档保存到 blogs/年/月/原文件名.md，成功后移走草稿；独立笔记则保留原件、创建独立博客副本。冲突不覆盖，失败保留。blog 默认不调用 AI，明确加 --tag 才会先打标签。已归档文章可继续本地编辑，用 archive 刷新正文和索引标签。

## 3. 只读网页

\`\`\`sh
lazynote web
\`\`\`

打开终端显示的地址并保持该终端运行，另开终端整理内容，完成后刷新网页。阅读网页不能编辑或执行整理。

## 4. 模型配置

只有 link 和 tag 的标签阶段需要模型；未配置、配置错误或调用失败会阻止新收藏，URL 留在 links.md，已有收藏不受影响。init 已在这个笔记项目创建 .env 模板；填写本目录的配置，不需要源码目录或源码项目的配置：

\`\`\`dotenv
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=填写服务商提供的模型名
OPENAI_API_KEY=填写自己的密钥
\`\`\`

不提交或分享密钥。config/models.yml 可指定多个模型与唯一默认项，密钥只引用本工作区 .env 的变量名。init、普通 blog、archive 和浏览不需要模型。收藏及标签生成可能产生模型费用。

## 备份与安全

备份整个内容目录，包含 .lazynote/ 的索引与原文历史。不要手动修改程序生成的标识。重复 init 只补齐缺失文件，不覆盖已有文件；这些示例不会自动变成收藏。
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

/** Shared by initialization, preference reset and workspaces predating the prompt file.
 * @type {string} */
const defaultTaxonomyPrompt = '根据内容选择已有主分类，优先复用规范标签。普通主题用自然中文，技术名保留标准写法。\n'

export { defaultTaxonomyPrompt }

/** Produce editable, credential-free defaults for missing workspace files.
 * @param {string} timeZone Workspace IANA time zone.
 * @param {boolean} [template] Seed starter categories without imposing any tags.
 * @returns {Record<string,string>} Workspace-relative paths and initial UTF-8 contents.
 */
export function workspaceTemplates(timeZone, template = false) {
  /** Editable domain names with stable public slugs.
   * @type {{name:string,slug:string,aliases:string[]}[]} */
  const categories = template ? [
    { name: '技术', slug: 'technology', aliases: [] },
    { name: '生活', slug: 'life', aliases: [] },
    { name: '人文', slug: 'humanities', aliases: [] },
  ] : []
  return {
    'links.md': '',
    'publish.txt': '',
    'README.md': workspaceReadme,
    '.env': workspaceEnv,
    'config/settings.yml': stringify(defaultSettings(timeZone)),
    'config/taxonomy.yml': stringify({ categories, tags: [], disabled: [], threshold: 3 }),
    'config/models.yml': 'models: []\n',
    'config/seo.yml': '{}\n',
    'config/publish.yml': '# 未排除的笔记可能公开，请在导出前核对。\nexclude: []\n',
    'config/prompts/taxonomy.md': defaultTaxonomyPrompt,
  }
}
