# 使用指南

日常只需在 `notes/` 写 Markdown，在 `links.md` 每行记一个网址，再运行 `lazynote sync`。**这会移动文件，也可能向模型发送正文。** 只想本地归档时用 `lazynote archive`。请先了解[权限设置](#3-隐私与自动标签)。

## 1. 首次安装

### npm 或源码

这两种方式都需要 Bun 1.4.2+ 在 `PATH` 中。npm 包含构建好的网页，安装后无需开发依赖：

```sh
npm install --global lazynote
lazynote -v
```

从源码安装则在源码目录执行：

```sh
bun install --frozen-lockfile
bun run build
bun link
```

找不到命令时用 `bun pm bin -g` 查看全局可执行目录并加入 `PATH`。源码链接指向当前目录，不要移动或删除它。更新代码后重新安装依赖并构建。

### 原生发行包与更新

GitHub Release 提供对应平台的归档后，可以通过 mise 安装内嵌运行时与前端的原生包，不另装 Bun。`OWNER` 换成实际发行仓库的所有者；固定版本时把 `latest` 换成已发布版本。

```sh
mise use --global github:OWNER/lazynote@latest
lazynote --version
```

目标平台为 macOS arm64 和 Linux x64（glibc），发行附件提供 `SHA256SUMS`。`lazynote update` 只更新已确认来源的 LazyNote：npm 全局安装更新到最新版，mise 安装使用对应 backend 的 `upgrade --bump`，**会更新固定版本或范围**。要保留版本限制，请自行使用 mise 更新。源码链接、安装来源不明或有歧义时需手动更新。升级软件不迁移内容。

### 从 1.x 升级

先暂停自动部署并备份整个工作区，包括隐藏文件、配置、历史和索引。不要直接把旧工作区推到公开仓库。

1. 在备份副本中运行 `lazynote migrate`。核对报告、解决冲突后，才用 `lazynote migrate --apply` 备份并应用。迁移可补齐分组配置和目录、转换旧首页设置、移除词典的旧 `categories`，并将识别出的根目录旧文稿迁入 `notes/`，设置 `private: true` 和 `ai: false`。**不会处理 `drafts/`，也不会批量转换旧博客归档或给旧收藏改名。**
2. 旧 `blogs/` 中需保留的文章改作 `notes/YYYY/MM/` 下的笔记。按 `created` 核对年月，不要覆盖同名文件。若整理旧收藏文件名，请保留身份和来源，重名加序号。一起核对索引、相对链接、图片和附件、AI 排除路径以及 `config/publish.yml` 中的每一条排除路径。不要仅改文件名就重新发布。
3. `config/taxonomy.yml` 只保留 `tags`、`disabled` 和 `threshold`；检查自定义提示词，去掉主分类要求。若旧文稿依靠联合锁保护标签，改成 `tags_locked: true`。在 `config/seo.yml` 的 `topics` 中，逐项确认后把标签覆盖项改成明确的 `tags/<slug>`；删除旧分类项，不能把旧分类的索引许可转给同名标签。
4. 先跑 `lazynote check`，再核对 `publish 公开检出目录 --preview`。旧规则若整体排除了 `notes/`，迁入的文章也会被排除；只有确认所有其他笔记的公开范围后再调整。自定义工作流需要自行更新固定的 LazyNote 版本和站点校验规则，重新导出后再恢复部署。

2.0 不再区分博客和笔记，也没有独立博客命令、快捷添加命令、浏览器扩展或批量打标签参数。网址统一写入 `links.md`。旧的抓取补全、重新获取选项不再适用。

## 2. 创建工作区

在源码和发布仓库之外创建内容目录：

```sh
mkdir -p ~/Documents/my-notes
cd ~/Documents/my-notes
lazynote init
lazynote
```

`init` 补齐缺失文件，不放演示内容，不覆盖已有密钥、文稿和自定义工作流。它不会发布。常用位置：

```text
notes/                      新笔记
notes/2026/01/读书笔记.md    已归档笔记，仍是同一个原件
links.md                    待收藏网址
links/                      已保存、尚未按年月归档的收藏
links/2026/01/参考资料.md    已归档收藏
assets/                     本地附件
config/                     设置、模型、标签词典、SEO 和发布规则
.env                        本机密钥
.lazynote/                  索引、稳定身份和原文历史
```

如需草稿区，可自行保留 `drafts/`。其中的文件不扫描、不打标签、不归档、不发布，也不出现在阅读页。准备收录时自行把文稿移入 `notes/`。

通常在内容根目录执行命令。`sync` 也可从子目录向上找到最近的工作区；显式设置 `LAZYNOTE_ROOT` 优先，相对路径以调用目录为准。阅读、设置和整理应指向同一工作区。备份整个目录，不要把 `.lazynote/` 当成构建缓存删除。文件以明文保存，须自行管理访问权限和 Git 忽略规则。

## 3. 隐私与自动标签

### 文件权限

普通 Markdown 不要求文件头。敏感文件可在开头加入 YAML，例如：

```yaml
---
title: 个人计划
created: 2026-01-15
private: true
ai: false
tags: [时间管理]
tags_locked: true
---
```

| 字段 | 作用 | 不会做什么 |
| --- | --- | --- |
| `private: true` | 禁止公开导出 | 不阻止发给模型，也不隐藏本机阅读内容 |
| `ai: false` | 禁止发给模型，包括手动 `tag` | 不禁止公开 |
| `tags_locked: true` | 保护现有标签，跳过 AI 打标签 | 不改变公开资格或归档位置 |

要按路径禁用 AI，可在 `config/settings.yml` 中设置 `ai.exclude`，例如禁止所有收藏和指定目录内的笔记：

```yaml
ai:
  exclude:
    - links/
    - notes/私人/
```

只接受以 `notes/` 或 `links/` 为根的相对文件或目录路径，不支持通配符。默认 `[]` 不额外排除路径。完全不用 AI 时列出 `notes/` 和 `links/` 两项。**这与 `config/publish.yml` 的公开黑名单是两份独立的配置。**

### 模型配置

仅在可信任的工作区 `.env` 填写密钥，勿提交或转发。以下是 OpenAI 兼容接口的单模型配置示例，不代表已验证你的服务：

```dotenv
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4.1-mini
OPENAI_API_KEY=填写自己的密钥
```

地址使用 API 根路径，不加 `/chat/completions`。如需多模型，在设置中心或 `config/models.yml` 配置，例如：

```yaml
default: primary
models:
  - id: primary
    name: 主服务
    model: gpt-4.1-mini
    baseURL: https://api.openai.com/v1
    apiKeyEnv: OPENAI_API_KEY
```

`default` 必须是其中一个 `id`。仅在 `models: []` 且没有 `default` 时采用 `.env` 的单模型配置。确认接收方可信后再测试连接、预览或打标签，均可能计费。服务失败不自动改用其他模型。`link`、`archive` 和普通阅读不需要配置模型。

## 4. 收藏与统一整理

在 `links.md` 的每个非空行只写一个公开 HTTP(S) 地址，不加备注。不要记录带令牌或其他秘密的网址。

```text
https://example.org/article
https://example.org/course
```

### 一次完成

```sh
lazynote sync
```

依次处理网址、为有可用材料的新增或正文有变化的记录打标签、按年月移动笔记和收藏、更新索引及标签引用。成功打过标签且正文未变的记录不重复请求模型。部分失败不撤销成功项；退出状态非零时按输出核对具体文件。`sync` 不是跨设备同步，也不触发公开导出。

### 分步处理

以下命令可独立使用，不是运行 `sync` 后必须再做的步骤：

```sh
lazynote link
lazynote tag notes/读书笔记.md
lazynote archive
```

- **`link`** 只处理 `links.md`，新文件先放在 `links/`，例如 `标题.md`、`标题-2.md`。同一网址不重复收录。安全校验通过且网址和索引保存成功后才清理入口；地址被拒绝、写入失败或入口并发修改时保留原文。
- **`tag 文件.md`** 只为指定笔记或已保存的收藏重新生成标签，正文没变也会请求模型，但仍遵守权限和锁。可用相对路径或唯一文件名，重名时给出路径。使用本地正文或可靠简介，不抓取文中网址、不移动文件。写回 YAML 标签并保留手动标签、自定义字段和正文。失败不覆盖原文或旧标签。
- **`archive`** 在本地把待归档文件移动到 `notes/YYYY/MM/` 和 `links/YYYY/MM/`，不处理待收藏网址。笔记取 `created`，缺失时取首次收录日期；收藏取首次保存网址的日期，不是原文发布日期或执行归档的日期。可直接编辑归档后的文件，无需复制回根目录。

### 网址已保存但没有正文？

**网址保存成功就是已收藏。** 元信息、正文留存和打标签分别显示结果。`link` 不调用 AI；再次运行 `link` 或 `sync` 不会自动重抓已有收藏。公开信息不足时，可在本地补充标题或说明，勿改收藏身份和来源网址。

- 单篇文章（`article`）尝试留存可读的公开正文，保留标题、列表、引用、表格、代码缩进和安全链接。图片仅作引用，不下载，不绕过登录或付费限制。
- 教程体系（`course`）、工具（`tool`）和视频（`video`）只保存入口及可获得的公开资料，不遍历章节、不下载或转录视频。待识别（`unknown`）不猜测正文。只有资源类型使用 `article`，它仍是一条收藏。

### 标签词典与维护

笔记和收藏共用 `config/taxonomy.yml`。例如：

```yaml
tags:
  - name: JavaScript
    slug: js
    aliases: [JS]
disabled: []
threshold: 3
```

标签按核心主题选择，普通主题用中文，技术名保留标准写法。偏好在 `config/prompts/taxonomy.md`。新词成为候选后即可检索；达到引用门槛（默认 3 条不同记录）自动转正。别名归入规范名，同一记录只计一次；引用减少不自动降级。转正不等于公开或获准搜索引擎索引。

```sh
lazynote taxonomy                  # 规范名、别名、转正门槛
lazynote tags                      # 引用
lazynote tags pending              # 候选
lazynote tags check                # 质量问题
lazynote tags normalize            # 预览确定别名，不自动合并近义词
lazynote tags rename 原词 新词      # 保留原 slug
lazynote tags merge 原词 目标词     # 保留目标 slug
```

最后三条默认只预览；核对后按提示追加 `--apply 修订值`，冲突时重新预览。

## 5. 本机阅读与设置

```sh
lazynote web --open
```

保持终端运行。`web` 仅在本机提供只读阅读，默认从 4310 开始；需要管理设置时，另开终端执行 `lazynote setting --open`，默认从 4320 开始。`config/settings.yml` 中可设置 `webPort` 和 `settingPort`，临时 `--port 4400` 优先。占用时顺延，同一工作区的同类服务可复用。不传 `--open` 不自动打开浏览器。

**设置中心地址带有凭据，不要转发。** 刷新后若需重新授权，再次运行 `lazynote setting` 并使用完整地址。可在设置中心管理偏好、模型、标签词典、历史与索引，预览公开范围。遇到修订冲突先保留输入，再重载核对。`lazynote check` 只读检查，不自动修复。

- 工作台展示继续阅读、最近收录和常用主题；`#/notes` 和 `#/links` 分别打开笔记与收藏。`⌘K` / `Ctrl+K` 全局搜索，`/` 聚焦当前列表搜索。收藏可按资源类型筛选。
- 列表先筛选排序，再按每页 24 条分页。关键词即时生效，筛选抽屉先预览后应用。多个标签须全部满足，可选标签旁的数字表示再选它后剩下的记录数。点击记录上的标签可跨类型查看同一主题。
- 打开 `#/record/记录标识` 后，可跨页连续阅读，返回时恢复原筛选、页码、滚动和焦点。文章目录按标题定位；窄屏按需展开面板。外观、最近阅读和续读位置保存在当前浏览器中，按工作区隔离。
- 支持 Markdown 相对链接、`[[目标]]`、`[[目标|显示文字]]` 和反向链接。有效 YAML 文件头不混入正文；清单只读。代码按明确的语言高亮，Mermaid 在本机严格模式渲染，错误保留源码。阅读、刷新都不会抓取、打标签或移动文件。

## 6. 公开发布

### 公开发布到 GitHub Pages

**发布检出必须是内容目录之外的独立 Git 仓库。** 公开站点首页展示笔记，收藏只公开标题、标签和原网址。公开仓库还可读到所选笔记的整份原文，包括文件头和注释；图片、引用和附件也须逐项审核。不要把整个工作区推到公开仓库。

`config/publish.yml` 对笔记、收藏摘要和附件使用同一份黑名单。`exclude: []` 不排除任何路径，规则缺失或损坏则不放行内容。`private: true` 优先；无法可靠判断私有标记时不公开对应内容。示例：

```yaml
exclude:
  - notes/私人/
  - links/2026/01/内部资料.md
  - assets/私人/
  - "**/内部草案.md"
```

若仍有旧 `publish.txt`，先备份，将不应公开的路径加入 `exclude`，再移走旧清单。引用私有材料可能阻止导出，请修正引用后再次预览。

```sh
# 先将单独创建的公开仓库克隆到工作区外，替换 ORG/REPO
git clone https://github.com/ORG/REPO.git "$HOME/Documents/public-notes"
cd "$HOME/Documents/my-notes"
lazynote publish "$HOME/Documents/public-notes" --preview
# 审核新增、变更和撤下范围后再导出
lazynote publish "$HOME/Documents/public-notes"
```

导出不提交、不推送、不修改 GitHub 设置。公开搜索、推荐、反向链接、标签归档页、年月归档和站点地图都只基于公开集合。站点地址与索引许可在设置中心或 `config/seo.yml` 配置，标签页覆盖项用明确的 `topics` 键，例如：

```yaml
topics:
  tags/js: {description: JavaScript 笔记, index: true}
```

核对独立检出中的所有变更和 `.lazynote-site` 清单，仅暂存确认可公开的文件，再检查 `git diff --cached`。提交并推送到 `master` 前，在 GitHub 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。生成的 `.github/workflows/pages.yml` 只在 `master` 上部署，也可选择该分支手动运行。它按清单校验并组装 `site/` 静态文件，不读取私人工作区、不运行 `sync`。只有部署成功后站点才会更新。

撤下内容时设置私有标记或增加排除项，再预览、导出并部署。**撤下站点内容不能删除 Git 历史、缓存或已下载副本。**

## 7. 遇到问题

| 情况 | 处理 |
| --- | --- |
| URL 仍在入口 | 检查地址是否为公开 HTTP(S)、安全限制、文件权限或并发修改；修正后再运行 `link`。 |
| 标签没有变化 | 检查可用正文、模型配置、`ai: false`、`ai.exclude` 和 `tags_locked`。确需重算时用 `tag 文件.md`。 |
| 归档或写入冲突 | 先保留两份内容，对照报告、历史和备份解决冲突，不要直接清空索引或删除锁。 |
| 网址已保存但标签生成失败 | 收藏仍在。检查模型或补充可靠材料，再对该收藏执行 `tag 文件.md`。 |
| 网页缺少构建产物 | 源码安装回源码目录运行 `bun run build`；发行安装重新安装完整包。 |

开发命令见[项目 README](../README.md#开发检查)。
