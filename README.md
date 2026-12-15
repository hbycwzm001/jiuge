<img src="plugins/jiuge/skills/jiuge/assets/giuge.png" alt="Giuge" width="96" height="96">

# Giuge

**换个聊天，接着上次的事往下做。** 你也可以像以前一样叫它“九哥”。

你说“开工”，它会找上次的进度，先告诉你做到哪了。要是卡住了，它会说清楚哪里受影响、准备怎么处理、需不需要你帮忙。

> 比如，卖掉 3 件以后应该剩 7 件，页面却显示 13 件。先别用它盘点，我来查哪里算反了。

[下载 0.2.0](https://github.com/hbycwzm001/jiuge/releases/tag/v0.2.0) · [反馈问题](https://github.com/hbycwzm001/jiuge/issues) · [MIT 许可](LICENSE)

<details>
<summary>English overview and installation</summary>

Giuge helps coding assistants pick up where you left off. It saves goals, decisions, pause reasons and next steps inside your project. A failed check stops sign-off, and changes to the project invalidate earlier results. The included scripts run locally without a model service. Sending a handoff to a private repository is optional and requires your permission.

For Codex, install with `codex plugin marketplace add https://github.com/hbycwzm001/jiuge.git` followed by `codex plugin add jiuge@jiuge-local`. Start a new chat, select Giuge and ask what to do next. Requires Git and Node.js 20 or later. A Claude Code plugin entry and a standalone skill are included. Claude Code still needs live verification. Run `node tools/demo.cjs` for a local demo. MIT licensed.

</details>

## 怎么装

把下面这句话发给能在你电脑上安装插件的助手。

> 帮我从 https://github.com/hbycwzm001/jiuge 安装 Giuge。先看看我的助手能不能用，装好后检查一下，告诉我怎么开始。请保留现有设置，别替我打开自动提醒，也别动我的项目。

装好后，在项目里新开一个聊天，选择 **Giuge**，试着说 **“Giuge，开工。上次做到哪了？”**

第一次用，还没有记录也没关系。你可以说“帮我记住这个项目，下次先看库存”。它会先确认要记在哪个项目里。

| 你想做什么 | 可以这样说 |
| --- | --- |
| 先看看，别改文件 | Giuge，帮我看看这个项目现在能做什么。 |
| 准备换电脑 | Giuge，交接。帮我看看回家能不能接着做。 |
| 先停一下 | 先暂停，等我确认价格再继续。 |
| 查查能不能用了 | 我能开始用了吗？哪些还没试过？ |

## 换台电脑时要知道的事

“交接”会把没做完的事也记下来。如果你同意把项目传到指定的私人仓库，助手会核对保存范围，再上传并取回来对照。只存在这台电脑上的内容，换台电脑看不到。编辑器里没保存的修改也带不走。

换电脑后，先打开同一个项目，再说“Giuge，开工”。助手会找最新的交接记录，遇到两边都改过的文件会先告诉你。**平常聊天、暂停或关闭窗口都不会自动上传。** Giuge 本身是开源的，你的项目仍由你决定是否公开。

## 哪些助手能用

- **Codex** 可以从本页的 GitHub 地址安装。自己加的插件和官方商店里的插件是两回事，能从这里装不代表已经上架。
- **Claude Code** 有安装入口，还没在真实聊天里试过，建议先拿样例项目试。
- **其他助手** 如果支持导入技能，可以下载 [单独的技能包](https://github.com/hbycwzm001/jiuge/releases/download/v0.2.0/Giuge-skill-0.2.0.zip)，解压后导入整个 `jiuge` 文件夹。需要能访问项目文件并运行 Node.js 20 或更高版本。只能聊天的助手无法在你的电脑上保存进度。

使用单独的技能包时，请主动说“开工”或“交接”。它不会在聊天开始或结束时自动提醒你。各平台试用情况见[适配记录](docs/13-跨平台与Git开源计划.md)。

## 给帮忙安装的助手

核对来源是 [hbycwzm001/jiuge](https://github.com/hbycwzm001/jiuge)，并先检查 Git、Node.js 20 以上及平台的插件支持。展示名称为 Giuge，原安装标识 `jiuge@jiuge-local` 保持不变。装过完整插件就不必重复装技能。发现同名市场先核对来源，别覆盖其他设置。

### Codex

在支持 `codex plugin` 的环境中运行。先用 `codex plugin marketplace list` 看是否已添加。只执行需要的步骤。

```sh
codex plugin marketplace add https://github.com/hbycwzm001/jiuge.git
codex plugin add jiuge@jiuge-local
codex plugin list --marketplace jiuge-local --json
```

核对安装版本和启用状态。重新打开 Codex 或新开聊天，选择 Giuge。若用户希望自动提醒，请用户本人在 Hooks 设置里查看 SessionStart 和 Stop 的内容与来源，再决定是否启用。未启用时仍能主动开工和交接。

### Claude Code

```sh
claude plugin marketplace add hbycwzm001/jiuge
claude plugin install jiuge@jiuge-local
```

### 更新和卸载

更新前核对来源，先告诉用户新版改了什么。用户确认后，Codex 可运行 `codex plugin marketplace upgrade jiuge-local`，再查版本。卸载用 `codex plugin remove jiuge@jiuge-local`，确认不再使用该市场后可运行 `codex plugin marketplace remove jiuge-local`。保留项目记录。

[Codex 插件说明](https://developers.openai.com/plugins/build/plugins) · [Claude Code 插件说明](https://code.claude.com/docs/en/plugins/create-marketplace)

## 给维护者

Windows 上可双击 [体验九哥.cmd](tools/体验九哥.cmd) 看一个库存算错再修好的例子。只用临时样例，不会碰真实订单。完整检查还需要 Git 和支持 plugin、app-server 的 Codex。无需 npm install。

```sh
node --test tests/*.test.cjs
node tools/install-test.cjs
node tools/install-test.cjs --git
node tools/demo.cjs
```

“交接”会另存到 `codex/jiuge-handoff/` 开头的分支，主分支可能还停在旧版。只保存审阅过的磁盘文件，不带上原分支历史或单独的暂存版本。开工先核对两边，保留原目录。无法上传或取回核对时，要明确说哪些文件还没同步。

`node --test` 会核对实际测试数，其他检查需先绑定命令。缺项、暂停、范围外变化或文件与验证记录不符都会阻止正式结项。普通聊天最多提醒，正式交付仍要检查。实际使用是否满意由用户决定。

请勿在项目记录或反馈中写入密钥、客户资料或完整聊天。分享前检查 `.jiuge/state.json` 的可见范围。本机验证记录保留在本机。

[开工和交接流程](plugins/jiuge/skills/jiuge/references/workflow.md) · [命令参考](plugins/jiuge/skills/jiuge/references/commands.md) · [发布与维护](docs/13-跨平台与Git开源计划.md)
