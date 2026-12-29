# 兰台（LANTAI · 历史研究工作台）

面向历史研究的本地优先证据链与开放插件工作台。当前为第一版可运行实现（对应《理论设计.md》第一阶段与部分第二、三阶段能力）。

## 下载 Windows 桌面版（推荐直接使用）

前往 [GitHub Releases 最新版本](https://github.com/smmt543345/lantai-workbench/releases/latest) 下载：

| 文件 | 适合场景 | 说明 |
| --- | --- | --- |
| `Lantai-Setup-0.2.1.exe` | 日常长期使用（推荐） | 安装版：可选安装目录，自动创建「兰台」桌面与开始菜单快捷方式，卸载干净 |
| `Lantai-Portable-0.2.1.exe` | 临时使用 / 免安装 | 便携版：双击即运行，不写注册表，可放在 U 盘里带走 |

- **运行要求**：Windows 10/11（64 位）。安装包已内置 Node 运行时、前后端与字体，**不需要另外安装 Node.js**。
- **安装包瘦身（v0.2.1）**：剔除了打包时误带的前端专用依赖、source map（约 36 MB）与 53 种非中英界面语言包。安装包由约 190 MB 降到约 135 MB，便携版由约 168 MB 降到约 122 MB（压缩包缩小约 28%），内置运行依赖目录从约 120 MB 精简到 18 MB。
- **数据保存位置与迁移**：默认保存在 `%APPDATA%\lantai\data`，重装或升级不会删除数据。按 `Alt` 键呼出菜单栏 →「文件 → 更改数据保存位置…」可直接改到 D 盘等位置（切换目录只改变存放位置，不会自动搬移旧文件；手动复制旧目录内容到新目录即可迁移）。
- **退出自动备份数据库**：桌面版每次正常关闭时会自动把所有 SQLite 数据库快照到 `data/backups/db-<时间>/`，只保留最近 7 份，不占多少空间，防止意外写坏库文件。
- **软件内检查更新**：菜单栏「帮助 → 检查更新…」可查询 GitHub 最新 Release，有新版本时一键跳转下载页。
- **Python 插件说明**：核心阅读、摘录、考证、写作、表格导入与引注完全离线可用，不依赖 Python；Python 类插件只在实际调用时按需启动，未安装 Python 时会给出明确提示且不影响主程序。旧版 `.doc/.wps` 转 PDF 若需使用 LibreOffice 转换，需本机已装 LibreOffice。
- **首次打开安全提示**：开源构建未购买商业代码签名证书，Windows SmartScreen 可能提示「未识别的应用」，点击「更多信息 → 仍要运行」即可。

## 它能做什么

- **材料与版本分开管理**：作品、版本/点校本、具体 PDF/图片/文本载体分层保存；原文件按 SHA-256 只读存放，永不原地改写；相同哈希文件自动去重。
- **宽口径导入（不设死格式白名单）**：
  - 任何扩展名的文件都可以入库；暂不识别正文的格式保存为“原件附件”，可下载查看，绝不直接丢弃。
  - 文本类自动识别 `UTF-8 / UTF-16LE / UTF-16BE / GB18030（GBK）` 编码，原文件不改，阅读器显示解码后的干净正文；HTML/XML 自动提取可读正文供搜索。
  - Word（`.docx/.doc`）、WPS（`.wps`）、ODT、RTF 在装有 LibreOffice 的机器上本地转换为**派生 PDF 阅读版**（可在阅读器分页浏览、选文建锚点），原件完整保留；DOCX 在未装 LibreOffice 时也能直接抽正文。
  - EPUB 按 OPF spine 顺序拆章节，章节标题自动作为摘录定位标签；CSV/TSV/HTML 等文本均可入库。
  - **ZIP 材料包**：默认安全拆包把内部文件逐个导入（忽略 `__MACOSX` 垃圾文件，拦截路径穿越与软链接），也可选择整包作为单个附件存档。
  - **表格与书目批量向导**：支持 `.csv/.tsv/.xlsx`（`.xls` 借本机 LibreOffice 转换）按行建材料，自动识别列并允许手动改映射；未映射列默认合并进备注不丢列；可选“文件路径”列把本机 PDF/文件一并挂接。书目支持 BibTeX、RIS（含知网单空格标签与多行续行）、CSL JSON 文件或文本粘贴自动识别。列映射可保存为**个人预设**（按表头名匹配，换列序也能复用）。
  - **先建书目、后补原件**：手动录入不再强制填正文；只有书目的卡片显示“仅书目 · 待补原件”与“补传原件”按钮。空卡补传文件保留原卡 ID；已有文件的卡片再补文件时在同一版本下新增载体，不覆盖旧文件。
- **不断链的摘录锚点**：PDF 文字层选文、扫描 PDF 原图框选、图片框选、纯文本选文四种捕获方式；保存精确引文、前后文、印刷页/叶标签、PDF 页码、相对位置高亮与图版快照，一键从摘录/脚注跳回原页原位置。
- **史料批判内置**：按文类（正史、诏令、奏议、方志、碑刻、现代研究等）给出可勾选的检查清单；记录成文时间与记事时间、信息来源距离与本地校勘备注。
- **来源依赖与互证去虚**：标记“引用 / 取材 / 同出一源”关系，计算推定独立来源簇，避免把方志转抄奏议误当多方独立互证。
- **文献陈述 ≠ 历史主张**：基础证词卡（复述命题、说话位置、言语行为、模态、极性、原始纪年与地名，含核验状态）与论点卡分开；论点挂支持、反对、限定、背景四类证据，记录推理担保、缺载推知说明与替代解释。
- **对读考证台**：多段原文并排显示、调列序、按时间/人物/数字/措辞等自定义对齐行记录分歧，分歧结论可直接转为论点。
- **写作与引注核验**：草稿支持 `[[quote:摘录ID]]`（插入原句与脚注，保证逐字一致）、`[[excerpt:摘录ID]]`、`[[cite:材料ID|定位]]`；内置离线 CSL 样式（GB/T 7714 2015 注释体/顺序编码/著者出版年、Chicago 脚注/著者年份），导出 CSL JSON、BibTeX、证据矩阵 CSV、证据附录 Markdown、W3C Web Annotation JSON，并生成全项目预检报告。
- **本地全文检索**：支持中文 1 字、2 字精确子串（不依赖对古汉语失效的空格分词）、文类/标签/核验状态过滤；PDF 导入时服务端自动抽取逐页文本，阅读器打开后也会补抽页面文本；语料集快照冻结统计范围。
- **开放插件微内核**：
  - 零代码声明式插件（`.hwpkg` zip 包或目录安装）：自定义字段、文类检查清单、导出配方、正则抽取命令；
  - Python 进程外沙箱插件（JSON-RPC stdio）：独立进程与超时杀进程树保护、权限网关（只读域、网络域名白名单）、命令提案返回 + 人工确认批次提交 + `batch_id` 整批撤销；
  - 卸载插件自动清理进程、命令、字段面板与扩展贡献，已写入的扩展字段值默认保留且可读可导出；缺失插件不影响核心项目打开。
- **个人习惯与配置分层**：内置“标准考据 / 极简离线考据 / 写作与反证”多个 Profile，一键切换；个人偏好、项目政策（`project.profile.yml`）与会话临时覆盖分层合并，界面可查看每个配置值来自哪一层。
- **外部连接可选**：CSL JSON / BibTeX 导入，Zotero 本地/云端 API 同步与字段冲突保护，Obsidian Markdown 导出/导入，可关闭的 OpenAI 兼容模型候选证词抽取（强校验引文必须在原摘录中，否则按幻觉拦截），以及本机 MCP Server（只读工具 + 只生成未核验候选的写入工具）。

## 运行环境

- Node.js 24（使用内置 `node:sqlite`，无需编译原生数据库模块）
- Python 3.10+（只有运行 Python 插件才需要；核心阅读、摘录、写作不需要 Python）
- 界面字体已内置 `Noto Serif SC`（思源宋体同源）、`Noto Sans SC`、`Inter` 的可变字体子集，完全离线加载；字体遵循 SIL Open Font License 1.1（许可证文本随构建输出到 `dist/client/licenses/`）。

## 启动

开发模式（后端 3780 + 前端热更新 5173）：

```bash
npm install
npm run dev
```

浏览器打开 `http://127.0.0.1:5173`。

生产/单端口模式（后端直接托管构建后的前端）：

```bash
npm run build
npm start
```

打开 `http://127.0.0.1:3780`。可通过 `PORT`、`HW_DATA_DIR` 或命令行 `--port`、`--data-dir` 指定端口与数据目录。服务只监听 `127.0.0.1`。

### 自行打包 Windows 桌面端

```bash
npm install
npm run build:desktop
```

产物输出在 `release/` 目录（NSIS 安装包与 portable 免安装版）。桌面端由 `electron/main.mjs` 在主进程内直接启动后端并监听 `127.0.0.1` 随机空闲端口（避免端口冲突），前端与内置插件、CSL 资源随包分发，数据目录独立于安装目录。

首次进入可点击“新建示例项目”自动生成一组**明确标注为虚构的教学史料**，立即体验来源转抄、冲突记载、反证、对读与脚注回溯。也可执行：

```bash
npm run seed:demo
```

## 测试与构建检查

```bash
npm test          # node:test 后端领域、插件运行时、集成与安全测试
npm run build     # TypeScript 类型检查 + Vite 生产构建
```

## 自己设计插件

使用内置 CLI（纯 Python 标准库）：

```bash
# 生成声明式插件骨架
npm run plugin -- init ./my-plugin --id com.me.my-tool --name "我的考证字段包" --runtime declarative

# 生成 Python 插件骨架
npm run plugin -- init ./my-py-plugin --id com.me.my-py --name "我的处理脚本" --runtime python-sidecar

# 体检与打包（zip 根目录必须直接包含 plugin.yaml）
npm run plugin -- doctor ./my-py-plugin
npm run plugin -- pack ./my-py-plugin -o ./my-py-plugin.hwpkg
```

然后在工作台“插件与扩展 → 插件与批次”上传 `.hwpkg`（或直接填本机目录路径）安装。

### 声明式插件最小例子（`plugin.yaml`）

```yaml
id: com.me.epitaph-fields
name: 墓志考释字段包
version: 0.1.0
runtime: declarative
defaultEnabled: true
contributes:
  customFields:
    - appliesTo: item
      key: stone_condition
      label: 原石保存状况
      type: enum
      options: [完整, 局部残泐, 严重残泐, 不详]
      default: 不详
  checklists:
    - appliesToTag: 墓志
      title: 墓志核对清单
      items: ["区分立碑年代与追述年代", "核对原石、拓片与录文关系"]
```

更多接口约定见 `docs/开发契约.md`，理论边界见 `理论设计.md`。

## 数据目录与备份

默认所有运行数据放在项目根目录 `data/`（已在 `.gitignore` 排除）：

```text
data/
  hw.sqlite                 # 全局项目注册、插件注册、Profile 与偏好
  secrets.json              # 本机 API Key / MCP Token（权限 0600，不返回前端明文）
  projects/<项目ID>/
    project.sqlite          # 该项目全部证据、证词、论点、批次与审计数据
    originals/              # 原始文件（按 SHA-256 存放，不改写）
    snapshots/              # 图版摘录快照
    exports/                # 导出文件与 Obsidian 默认导出目录
    backups/                # 手动备份
    plugin-data/            # 插件私有数据目录
    project.profile.yml     # 项目政策配置补丁（可选）
```

项目卡片上的“备份”会在 `backups/` 生成带时间戳的数据库备份与说明。卸载插件不会删除你已经写入的扩展字段值。

## 外部应用注意

- **Zotero**：离线/内网使用时在 Zotero 设置中开启本地 HTTP API，默认地址 `http://127.0.0.1:23119/api`。工作台从不直接写 Zotero 的 SQLite 数据库；书目字段冲突会列出并保留本地值，考证字段不会被远端覆盖。
- **Obsidian**：导出目录默认在项目 `exports/obsidian-vault` 下生成带 UUID frontmatter 的 Markdown；可把这个文件夹作为 Obsidian 库打开。生成的引文投影以工作台冻结原文为准。
- **AI 与离线保护**：AI 默认关闭。项目政策设为 `networkPolicy: offline` 时，宿主权限网关会在网络层拦截插件、AI 与连接器的所有 HTTP 外发（包括 127.0.0.1 外部服务）；`metadata-only` 则禁止外发原文和批注。AI 抽取只返回候选提案，必须由你确认后通过可撤销批次写入，且 `reviewState` 保持“未核验”。

## 当前 v0.1 的范围边界（后续迭代路线）

第一版已经完整可用的是**本地证据链 + 插件运行时 + 配置分层 + 外部连接基础**。以下理论设计中的能力按顺序留待下一阶段：

1. **可视化零代码“插件设计器”界面**：当前声明式插件已能完整安装、启停并生效（自定义字段、检查清单、导出配方、正则命令），通过编辑 YAML/JSON 或 `npm run plugin -- init` 脚手架创建；图形拖拽式设计器与内置自动化节点编辑器属于下一阶段 UI 封装。
2. **在线插件市场与多人协同**：当前支持本地目录、`.hwpkg/.zip` 离线与 Git/本地包分发；在线市场索引与多人实时权限尚未开放。
3. **原生桌面壳（Electron/Tauri）**：当前用 `启动工作台.bat` 一键启动本地 Node Host 并打开浏览器（只监听 127.0.0.1），所有 API、SQLite 与 Python sidecar 均已是桌面架构可复用的同一套后端；Word/WPS 实时域代码插件同理属于后续专用桥（当前支持结构化 CSL 引注、Markdown 脚注导出、CSL JSON/BibTeX）。
4. **历法/地名外部库内置数据**：历法规则与地名匹配 seam 已在插件清单与配置层预留扩展位置，内置历史地名库数据包（如 CHGIS）尚未随第一版分发。
