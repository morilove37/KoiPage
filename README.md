<div align="center">
  <img src="public/brand/koipage.png" width="96" height="96" alt="恋页 KoiPage 图标" />

  <h1>恋页 KoiPage</h1>
  <p><strong>收藏相遇，续写下一页。</strong></p>
  <p>Windows 上的本地 Galgame 与视觉小说管理器。</p>
  <p>
    <a href="https://github.com/morilove37/KoiPage/releases/latest"><strong>下载 Windows 版</strong></a> ·
    <a href="#快速上手">快速上手</a> ·
    <a href="#界面预览">界面预览</a> ·
    <a href="https://github.com/morilove37/KoiPage/issues">反馈问题</a> ·
    <a href="https://ifdian.net/a/koipage">爱发电支持</a>
  </p>
</div>

扫描磁盘上的游戏目录，自动匹配作品资料，用封面、文件夹和标签整理游戏库。回到首页可以继续上一次游玩，查看近期记录，或从游戏库随机挑一部开始。

![恋页首页，展示最近游玩的作品、启动入口和游戏库统计](docs/screenshots/home.webp)

## 下载与安装

前往 [GitHub Releases](https://github.com/morilove37/KoiPage/releases/latest)，在 **Assets** 中选择以 **`_x64-setup.exe`** 结尾的 Windows x64 安装包。需要 MSI 格式时，选择 **`_x64_zh-CN.msi`**。运行需要 Microsoft WebView2。已安装的用户可以在 **设置 → 关于** 检查更新。

**v0.8.4** 为作品资料补上制作人员、角色与声优，新增游戏内截图与 CG 相册，数据管理加入 WebDAV 同步和账号收藏一键导入，存档备份可以自动探测位置；首页「下一部玩什么」升级为智能推荐与盲盒，启动画面改为剪纸风月夜樱景与翻页转场，界面英文覆盖更完整。[v0.8.4 更新说明](docs/releases/v0.8.4.md) · [完整更新日志](CHANGELOG.md)

## 功能

| 功能 | 可以做什么 |
| --- | --- |
| **导入与匹配** | 选择启动文件、拖入游戏或扫描目录，逐款确认或批量导入。支持 VNDB、Bangumi、NextMoe、2DFan，可选资料源，也可手动录入。 |
| **整理游戏库** | 切换网格和列表，按标签、状态、开发商筛选，管理文件夹与社团分类。支持自定义封面、裁剪、打码、批量编辑和键盘操作。 |
| **作品详情** | 查看简介、评分、制作人员与声优、2DFan 攻略与 VNDB 关联作品。设置单款启动方式、查看游玩历史和创建存档快照，也可在「截图与 CG 相册」中整理游戏内截图。 |
| **回顾游玩** | 自动记录启动后的游玩时长。用首页卡片、图表、日历和月度回顾查看足迹，也可以导出分享图。 |
| **实用工具** | 从同一处打开 Locale Emulator 转区、Magpie 缩放和 LunaTranslator 翻译，也可解压导入或使用 HTTP(S) 多连接下载。 |
| **备份与搬盘** | 导入导出游戏条目，备份数据库和封面，创建存档快照，检查并批量修复失效路径，也可通过 WebDAV 跨设备同步游戏库与存档。卸载游戏后可归档条目并保留游玩记录。 |
| **可选的在线功能** | 配置 [Bangumi 双向同步](docs/bangumi-sync.md)、[好友与邮件](docs/friends.md) 或 [AI 助手](docs/ai-assistant.md)。本地游戏库直接可用。 |

## 快速上手

1. 在 **游戏库 → 添加游戏** 选择 `.exe`、`.bat` 或 `.cmd`，也可以拖入游戏或扫描整个目录。
2. 核对匹配到的作品、封面和简介。可在 **设置 → 资料匹配** 调整资料源，或对旧条目运行「一键资料焕新」。
3. 打开作品详情，在 **路径与启动** 配置启动方式，点击 **启动游戏** 后会自动记录时长。
4. 回到首页查看最近记录和月度回顾。在游戏库里按 **F1** 可以查看键盘操作。

## 界面预览

截图取自 **v0.7.9** 客户端。首页、游戏库、作品详情与月度回顾展示从作者真实游戏库选取的条目、封面和游玩记录。作品资料与封面归各自权利人所有。

### 游戏库

![浅色游戏库，展示真实收藏的封面网格、搜索与筛选](docs/screenshots/library.webp)

### 攻略与关联

![作品详情的攻略与关联页，展示 2DFan 攻略列表和 VNDB 关联作品](docs/screenshots/guides.webp)

<details>
<summary>更多界面截图</summary>

### 作品详情

![作品详情的作品简介、封面、评分和游玩时长](docs/screenshots/detail.webp)

### 月度回顾

![月度回顾，展示本月游玩时长、天数和最常玩的作品](docs/screenshots/monthly-review.webp)

### 键盘操作

![游戏库快捷键，展示移动、打开详情、启动和多选操作](docs/screenshots/keyboard.webp)

### 实用工具

![实用工具页，展示解压导入、多连接下载和转区启动入口](docs/screenshots/tools.webp)

</details>

## 数据与文档

游戏库、设置和游玩记录保存在本机。可以在 **设置 → 数据管理** 更换数据库与图片资源所在的磁盘，导入导出 JSON／CSV，或创建包含数据库和本地图片的 `.koibak` 备份。搬到另一台电脑时，可在迁移向导中选带已创建的存档快照。恢复流程见 [备份恢复说明](docs/backup-format.md)。

- **使用指南** · [标签汉化](docs/localization.md) · [转区启动](docs/locale-emulator.md) · [窗口缩放](docs/magpie.md) · [游戏翻译](docs/luna-translator.md) · [解压导入](docs/archive-import.md)
- **网络与隐私** · [外部服务说明](docs/external-apis.md) · [隐私政策](docs/legal/privacy-policy.md) · [好友服务协议](docs/legal/friends-terms.md) · [个人信息出境告知](docs/legal/cross-border.md) · [第三方服务清单](docs/legal/third-party-services.md)

## 开发

本仓库公开桌面客户端源码，采用 **Tauri 2、Rust、React、TypeScript、Vite 和 SQLite**。开发需要 Windows x64、Node.js 24、项目声明版本的 pnpm、Rust stable、MSVC 构建工具、Windows SDK 和 WebView2。

```bash
git clone https://github.com/morilove37/KoiPage.git
cd KoiPage
corepack enable
pnpm install --frozen-lockfile
pnpm tauri dev
```

公开提交前运行 `pnpm check:public`。构建、验证和发布流程见 [开发说明](docs/development.md) 和 [版本发布流程](docs/publishing.md)。

## 资料来源与许可

作品资料来自 [鲲 Galgame 论坛／NextMoe](https://www.kungal.com/)、[VNDB](https://vndb.org/)、[Bangumi](https://bgm.tv/) 和 [2DFan](https://2dfan.com/)。资料与封面归各自权利人所有，使用时应遵守数据提供方的条款。恋页用于管理本机已有游戏，不提供游戏下载。

应用图标为《天津罪／アマツツミ》水无月萤的 Q 版再创作，角色归 Purple software 所有，本项目与原作官方无隶属关系。详见 [图标与角色来源](docs/branding.md)。

内置第三方工具保留原始许可与来源说明：

- [Locale Emulator](https://github.com/xupefei/Locale-Emulator)：相关组件按 LGPL-3.0 分发，见 [集成说明](docs/locale-emulator.md)。
- [Magpie](https://github.com/Blinue/Magpie)：按 GPL-3.0 分发，通过独立进程调用，见 [集成与许可说明](docs/magpie.md)。
- [LunaTranslator](https://github.com/HIllya51/LunaTranslator)：按 GPL-3.0 分发，附带第三方许可和对应版本源码，见 [集成与许可说明](docs/luna-translator.md)。
- [7-Zip](https://www.7-zip.org/)：解压组件按 LGPL 及 unRAR restriction 分发，见 [解压工具说明](docs/archive-import.md)。

恋页项目代码采用 **[GNU General Public License v3.0（GPL-3.0-only）](LICENSE)**。第三方依赖、内置工具、游戏资料、角色形象和图片仍遵循各自的许可与权利声明，不因本项目协议而改变。

## 反馈与作者

遇到问题时，请在 [Issues](https://github.com/morilove37/KoiPage/issues) 提供应用版本、复现步骤和截图。也可从 **设置 → 日志** 导出诊断日志用于反馈。

交流 QQ 群 **1055772679**。加群前请阅读群介绍并回答入群问题。

作者：[@morilove37](https://github.com/morilove37)。

抖音：**女友为了我变成4i** · 抖音号 **shuiwuyueying.** · [打开作者抖音主页](https://www.douyin.com/user/MS4wLjABAAAAcKXZbXNLc87TzVG6SzTXl4hUtoA0QbGgt57arDh-HxvVRSovn5fPvJvcD2mbrX8f?from_tab_name=main)。

## 支持恋页

如果恋页让你整理收藏、记录游玩时更方便，欢迎通过 [爱发电支持恋页](https://ifdian.net/a/koipage)，帮助项目持续开发、修复问题与维护相关服务。

赞助完全自愿，是否赞助都不影响正常使用。感谢每一份使用、反馈、分享与支持。
