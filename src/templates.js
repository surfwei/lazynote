import { stringify } from 'yaml'
import { defaultSettings } from './settings.js'

/** Content-root guide; examples remain documentation rather than live intake.
 * @type {string}
 */
const workspaceReadme = `# 我的 LazyNote

在 notes/ 写 Markdown 笔记，图片和附件放在 assets/。在 links.md 每行写一个 HTTP(S) 网址，不加标题或备注。drafts/ 由你自行管理，不收录、不打标签、不归档、不公开。

运行 lazynote 查看概览，lazynote web 启动只读网页，lazynote setting 单独启动设置中心。请勿转发设置中心的授权地址。完整命令见 lazynote --help。

## 统一整理

\`\`\`sh
lazynote sync
\`\`\`

依次收藏网址、为新增或正文有变化的笔记和收藏打标签、按年月归档、更新标签引用和索引。不会自动公开。部分失败时保留已完成的结果；即使模型未配置或调用失败，也会继续收藏和归档。

## 单独操作

- lazynote link 将网址保存到 links/，成功后才清理 links.md 中的对应行。尝试获取公开信息和单篇文章的可读正文，不下载视频、不遍历教程、不绕过登录或付费墙。抓取不完整也可以收藏，不自动重试抓取，不调用 AI。
- lazynote tag notes/我的笔记.md 只为指定笔记或收藏重新生成主题标签，即使正文未变也会重新生成。保留人工标签和正文，不移动文件。文件头中 tags_locked: true 可锁定标签。
- lazynote archive 把笔记移入 notes/年/月/，把收藏移入 links/年/月/。笔记按文件头 created 的日期归档，缺失时按首次收录日期；收藏按首次收藏日期。归档不联网，不需要模型。
- lazynote tags 查看标签引用，lazynote tags pending 查看候选标签。config/taxonomy.yml 管理规范标签、别名、禁用词和转正门槛。
- lazynote check 只读检查内容与索引。

## 公开与 AI 权限

笔记和收藏摘要默认可公开。请在 config/publish.yml 的 exclude 列表中排除私人路径，或在文件头标记 private: true。收藏只公开标题、标签和原网址。导出前核对归档后的路径、原文和附件。

private: true 只禁止公开，并不禁止 AI 处理。要禁止向模型发送某条内容，请在其文件头设置 ai: false；也可在 config/settings.yml 的 ai.exclude 列表中排除路径。例如同时禁止公开和 AI 处理：

\`\`\`md
---
private: true
ai: false
---
# 我的笔记
\`\`\`

## 模型配置

tag 和 sync 打标签时会向模型发送允许处理的内容，可能产生费用。请在本工作区的 .env 填写自己的 OpenAI 兼容接口配置：

\`\`\`dotenv
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=填写服务商提供的模型名
OPENAI_API_KEY=填写自己的密钥
\`\`\`

不提交或分享密钥。config/models.yml 可指定多个模型与唯一默认项，密钥只引用本工作区 .env 的变量名。

请备份整个内容目录，包括 .lazynote/ 的索引与原文历史。不要手动修改程序生成的标识。重复 init 只补齐缺失文件，不覆盖已有配置。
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
const defaultTaxonomyPrompt = '根据正文提炼具体主题标签，优先复用规范标签。普通主题用自然中文，技术名保留标准写法。\n'

export { defaultTaxonomyPrompt }

/** Produce editable, credential-free defaults for missing workspace files.
 * @param {string} timeZone Workspace IANA time zone.
 * @returns {Record<string,string>} Workspace-relative paths and initial UTF-8 contents.
 */
export function workspaceTemplates(timeZone) {
  return {
    'links.md': '',
    'README.md': workspaceReadme,
    '.env': workspaceEnv,
    'config/settings.yml': stringify({ ...defaultSettings(timeZone), ai: { exclude: [] } }),
    'config/taxonomy.yml': stringify({ tags: [], disabled: [], threshold: 3 }),
    'config/models.yml': 'models: []\n',
    'config/seo.yml': '{}\n',
    'config/publish.yml': '# 未排除的笔记和收藏摘要可能公开，请在导出前核对。\nexclude: []\n',
    'config/prompts/taxonomy.md': defaultTaxonomyPrompt,
  }
}
