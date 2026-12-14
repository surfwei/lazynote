# 懒记 · Chrome 快捷记录

在 macOS 或 Linux 的 Google Chrome 126+ 中按 **Alt+Shift+L**（Mac：**Option+Shift+L**），把当前网页的网址记到所选工作区的 `links.md`。不需要启动 `web` 或 `setting`。只记录网址，不读取网页正文、不调用模型，不立即整理。需要整理时，在目标工作区运行 `lazynote link`。

## 安装

1. 使用带有此目录的 LazyNote 源码或 npm 包，以及 Bun 1.4.2+。仅有原生单文件版不包含这个扩展。源码先按项目说明安装依赖；npm 全局安装后可用 `cd "$(npm root -g)/lazynote"` 进入包根目录。在每个目标工作区中确认已经执行过 `lazynote init`，有普通文件 `links.md`。
2. 打开 `chrome://extensions`，开启开发者模式，选择「加载已解压的扩展程序」，选择包中的 **`extension/chrome/`**，不是其上层目录。复制这张扩展卡片上的 32 位 ID，固定扩展图标。只授权自己从可信目录加载的扩展，不要使用他人提供的 ID。
3. 回到 **LazyNote 包根目录**，把下面的 ID 和目录替换为实际值。一次列出所有允许写入的工作区，可只指定一个。不要使用 `sudo`。

   ```sh
   bun --no-env-file extension/register.js '扩展程序ID' "$HOME/个人笔记" "$HOME/工作笔记"
   ```

4. 点击懒记图标，核对完整路径，选择目标工作区并点「保存选择」。即使只注册了一个目录，也不会自动选择。选择「暂停记录」并保存可停用。若快捷键冲突或未分配，在 `chrome://extensions/shortcuts` 重新设置；弹窗显示实际快捷键。

注册命令只授权指定的扩展 ID 和工作区，并替换之前的授权列表。移动或更新 Bun、包或工作区，或者更换扩展 ID 后，重新运行注册命令、在扩展管理页重新加载并核对选择。分发时随 LazyNote 包提供整个 `extension/`；若单独打包浏览器端，则压缩 `chrome/` 的内容，让 `manifest.json` 位于压缩包根部。接收端仍需在本机安装匹配版本的 LazyNote 包和 Bun。

## 使用与检查

把鼠标移到固定的图标上可查看本次结果和处理建议。快捷键针对按下时的标签页。可在临时工作区逐项检查：

- **SET**：未选工作区。保存「暂停记录」后，在普通网页按快捷键，确认没有新增记录。
- **URL**：地址不可用。在 `chrome://settings/` 等页面尝试，或使用含登录凭据的地址时不会记录。只接受单行 HTTP(S) 网址。
- **… → OK**：目标工作区已确认记录。选定一个工作区，打开 `https://example.org/`，按快捷键，核对只有所选 `links.md` 中有该网址。再次记录同一个待收藏网址不会新增重复行。**OK 不代表已抓取或归档。**
- **ERR**：未收到匹配的成功回执。可在选好临时工作区后将它暂时改名来验证；确认没有写到别处，再还原目录名。检查扩展 ID、Bun 和包路径、`links.md`、授权与文件权限。连接中断时记录也可能已经落盘，先核对再重试。

扩展只在快捷键手势时取得当前标签页的临时访问权；不注入脚本，不通过网页或网络开放写入接口。完整网址（含查询和片段）会进入本机工作区，可能包含私密信息；不要记录敏感链接。Chrome 本地存储只保存选定路径，不同步。只有当前用户下持有已注册 ID 的扩展能通过 Chrome 查询允许的目录、请求 `lazynote add <网址>`；不能指定程序、命令选项或任意文件。

## 卸载

在 `chrome://extensions` 移除扩展，再删除当前用户以下目录中的 `com.lazynote.capture.json` 和 `com.lazynote.capture` 两个文件。工作区内容不会因此删除。

- macOS：`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`
- Linux：`~/.config/google-chrome/NativeMessagingHosts/`
