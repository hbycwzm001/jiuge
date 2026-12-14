> **Jiuge — an AI project steward for coding agents.**
>
> Jiuge gives Codex and Claude Code a shared, persistent project memory: goals, decisions, pause reasons and the next step are saved in the workspace, so a new session can pick up exactly where the last one stopped. It also verifies that test evidence still matches the current code — when the code changes, stale passing results are invalidated automatically, and a failed test blocks technical sign-off.
>
> - Works as a Codex plugin, a Claude Code plugin, or a standalone skill
> - Local-first: no model calls, no cloud service, records stay in your workspace
> - Ships with a test suite and a no-install demo (`node tools/demo.cjs`)
> - MIT licensed, actively maintained
>
> Install (Codex): `codex plugin marketplace add https://github.com/hbycwzm001/jiuge.git` then `codex plugin add jiuge@jiuge-local`. Full guide in Chinese below; English docs are on the roadmap.

# 九哥 · AI 项目管家

**0.1.1 开源预览版** · [MIT](LICENSE) · [官方仓库](https://github.com/hbycwzm001/jiuge)

换一个聊天，仍能说清上次做到哪里。九哥把项目目标、决策、暂停原因和下一步保存在工作区，也会核对测试记录是否仍对应当前文件。完整插件包含一项中文 Skill、一套本地工具和两个可选的自动钩子。

## 直接把这句话发给你的 Agent

> 请从官方仓库 https://github.com/hbycwzm001/jiuge 安装九哥项目管家。先核对仓库来源和当前平台，按 README 安装适配版本，告诉我安装的版本和验证结果。钩子由我自己审阅，不要替我信任，也不要给当前项目自动建档。

需要 Git 和 Node.js 20 以上。使用 Codex 的 Git 市场还需要支持 `codex plugin` 的 CLI。已经装过完整插件时，无须重复安装同名技能。只说「安装九哥」在全新环境里可能遇到重名，请把官方链接一并提供。

### Codex

在开发机上运行下列命令会安装到**该用户**的 Codex 环境。若已有同名市场，先用 `codex plugin marketplace list` 确认来源，避免覆盖其他配置。

```sh
codex plugin marketplace add https://github.com/hbycwzm001/jiuge.git
codex plugin add jiuge@jiuge-local
codex plugin list --marketplace jiuge-local --json
```

重新打开 Codex 或新建聊天，在技能列表里选择「九哥」。如需自动交接和结束提醒，请在 Hooks 设置中审阅 `SessionStart` 与 `Stop` 的脚本和来源。未启用钩子时，仍可主动要求九哥读取项目记录。桌面「添加」直接导入 ZIP 尚未验证。

### Claude Code

仓库提供原生插件市场清单。以下为预览入口，真实会话自动触发仍待验收。

```sh
claude plugin marketplace add hbycwzm001/jiuge
claude plugin install jiuge@jiuge-local
```

### 其他 Agent

支持独立技能的宿主可以导入 [skills/jiuge](plugins/jiuge/skills/jiuge) **整个目录**，保留 scripts 和 references。只有能运行本地 Node.js 工具且能访问工作区，才可以读写记录和复核测试。仅导入 Skill 不会注册自动钩子。详见[适配计划](docs/13-跨平台与Git开源计划.md)。

## 怎么使用

1. 打开你要开发的工作区，说「九哥，先只读检查这个项目，告诉我实际进度」。
2. 确认目录后说「把这个项目接入九哥。保存目标，下一步验证库存扣减」。九哥只在明确要求后建立 `.jiuge`。
3. 换到同一目录的新聊天，说「九哥，继续」。换电脑时要带上已经保存的项目记录和源码，在新电脑重新验证。
4. 说「先暂停，等我确认」。九哥记录暂停原因，收到明确的继续要求后才能恢复。

## 怎样更新或卸载

可以说「请从九哥官方仓库检查新版，告诉我版本差异，等我确认再更新」。Codex 的 Git 市场更新命令如下。更新后重新核对安装版本、钩子和新会话。项目没有后台自动升级服务。

```sh
codex plugin marketplace upgrade jiuge-local
codex plugin list --marketplace jiuge-local --json
```

卸载可用 `codex plugin remove jiuge@jiuge-local`。若不再使用该市场，再用 `codex plugin marketplace remove jiuge-local`。卸载前备份各自工作区的交接记录。Git 市场用法参考 [OpenAI 插件文档](https://developers.openai.com/plugins/build/plugins) 和 [Claude Code 插件市场文档](https://code.claude.com/docs/en/plugins/create-marketplace)。

## 第一次体验

在 Windows 上双击 [体验九哥.cmd](tools/体验九哥.cmd)。它会在临时目录里建一个小店库存样例，让你看到五个结果。

1. 小店原有 10 件，卖出 3 件，程序却算成 13 件。
2. 测试失败，九哥拒绝技术结项。
3. 新进程读取交接，找回下一步「检查扣减公式」。
4. 修复后重新运行断言，得到 7 件。
5. 代码再次变化，旧的通过记录自动失效。

这段演示不调用模型、不安装插件、不接触真实订单。需要 Node.js 20 或以上。完整安装验证还需要 Git 和支持 plugin 及 app-server 的 Codex CLI。

## 常见请求

| 你可以这样说 | 九哥应该做什么 |
| --- | --- |
| 九哥，我想做一个小程序，但不知道怎么开始。 | 先问清用户和第一件要完成的事，讨论阶段不写项目 |
| 九哥，接手这个项目，先告诉我进度。 | 只读核对源码、分支和已有记录，说明冲突 |
| 九哥，把这个项目接入，继续上次开发。 | 在明确的范围内建档或恢复下一步，不覆盖已有工作 |
| 九哥，检查这次交付。 | 核对测试与当前代码，分别说明通过、缺失及未验证内容 |

## 开发者入口

从仓库根目录执行以下命令，运行时不需要 npm install。

```powershell
node plugins/jiuge/skills/jiuge/scripts/jiuge.cjs status
node --test tests/*.test.cjs
node tools/install-test.cjs
node tools/install-test.cjs --git
node tools/demo.cjs
```

[命令参考](plugins/jiuge/skills/jiuge/references/commands.md) · [适配计划](docs/13-跨平台与Git开源计划.md) · [反馈问题](https://github.com/hbycwzm001/jiuge/issues)

## 什么表示通过

直接调用 `node --test` 时核查 TAP 汇总并拒绝只报告文件名的空测试。其他检查需预先绑定命令摘要并核对退出码。缺项、暂停、范围外变化或工作区指纹不匹配都会阻止技术结项。测试是否充分和业务是否验收仍需独立判断。

项目记忆只保存显式交接内容。不要记录密钥、客户资料或完整聊天。分享仓库前检查 `.jiuge/state.json` 的可见范围。本机测试证据不随 Git 分发。欢迎在 GitHub 提交问题和 Pull Request，请先删除私人数据。
