<img src="plugins/jiuge/skills/jiuge/assets/giuge.png" alt="Giuge" width="96" height="96">

# Giuge

**你的 AI 项目管家。** 有个想法就能开始聊。它会先帮你想清楚给谁用、该做什么，提醒你可能漏掉的事和以后要花的钱。你也可以叫它“九哥”。

> 我想让顾客按地区挑特产，做个小程序合适吗？

Giuge 会先给建议，告诉你顾客从哪里进、点哪里、最后怎么办成事。方向定了，再给你看五版不同的界面。需要吉祥物就单独挑。想少看几版也可以。选好后你说按这版做，才开始正式制作。做完你亲手试，有问题就接着改。

说话和提问都用日常中文。你不用懂技术，也不用先填资料。它能自己查清的事就自己查。真要你拿主意时，会先说推荐怎么做、为什么，一次只问一件事。

当前公开版为 0.3.0。装过 Giuge 的话，用原来的地址更新即可。

[下载最新版](https://github.com/hbycwzm001/jiuge/releases/latest) · [反馈问题](https://github.com/hbycwzm001/jiuge/issues) · [MIT 许可](LICENSE)

<details>
<summary>English overview and installation</summary>

Giuge helps coding assistants pick up where you left off. It saves goals, decisions, pause reasons and next steps inside your project. A failed check stops sign-off, and changes to the project invalidate earlier results. The included scripts run locally without a model service. Sending a handoff to a private repository is optional and requires your permission.

For Codex, install with `codex plugin marketplace add https://github.com/hbycwzm001/jiuge.git` followed by `codex plugin add jiuge@jiuge-local`. Start a new chat, select Giuge and ask what to do next. Requires Git and Node.js 20 or later. A Claude Code plugin entry and a standalone skill are included. Claude Code still needs live verification. Run `node tools/demo.cjs` for a local demo. MIT licensed.

</details>

## 怎么装

把下面这句话发给能在你电脑上安装插件的助手。

> 帮我从 https://github.com/hbycwzm001/jiuge 安装 Giuge。先看看我的助手能不能用，装好后检查一下，告诉我怎么开始。请保留现有设置，别替我打开自动提醒，也别动我的项目。

装好后，在项目里新开一个聊天，选择 **Giuge**，直接说你想解决什么问题。

第一次用，还没有记录也没关系。你可以说“帮我记住这个项目，下次先看库存”。它会先确认要记在哪个项目里。

| 你想做什么 | 可以这样说 |
| --- | --- |
| 先看看，别改文件 | Giuge，帮我看看这个项目现在能做什么。 |
| 确认立项 | 按刚才说的方向建档，等我选好界面再开始做。 |
| 找回进度 | Giuge，开工。上次选了哪一版？ |
| 准备休息 | Giuge，交接。记下还有哪些没做好。 |
| 先停一下 | 先暂停，等我确认价格再继续。 |
| 查查能不能用了 | 我能开始用了吗？哪些还没试过？ |

## 项目档案存在哪里

新产品确认立项后，在项目内生成 `.jiuge/项目档案.md`。原有资料会保留。已有项目先核对，缺什么再补什么。每个重要决定和下一步都应及时记，交接时再核对相关文件。只有通过检查并亲自试过明确满意，才算产品验收完成。

你可以说“以后用小店的例子给我解释”或“忘掉这个习惯”。确认使用者和范围后，偏好按本机用户、使用者代号和项目分开，留在本机，不跟项目一起上传。具体见[项目管家用法](plugins/jiuge/skills/jiuge/references/product.md)。

## 交接时会发生什么

“交接”会把没做完的事也记下来。如果你同意把项目传到指定的私人仓库，助手会核对保存范围，再上传并取回来对照。只存在这台电脑上的内容，换台电脑看不到。编辑器里没保存的修改也带不走。

下次先打开同一个项目，再说“Giuge，开工”。助手会找最新的交接记录，遇到两边都改过的文件会先告诉你。**平常聊天、暂停或关闭窗口都不会自动上传。** Giuge 本身是开源的，你的项目仍由你决定是否公开。

## 哪些助手能用

- **Codex** 可以从本页的 GitHub 地址安装。自己加的插件和官方商店里的插件是两回事，能从这里装不代表已经上架。
- **Claude Code** 有安装入口，还没在真实聊天里试过，建议先拿样例项目试。
- **其他助手** 如果支持导入技能，可以下载 [技能包](https://github.com/hbycwzm001/jiuge/releases/download/v0.3.0/Giuge-skill-0.3.0.zip)，解压后导入整个 `jiuge` 文件夹。需要能访问项目文件并运行 Node.js 20 或更高版本。只能聊天的助手无法在你的电脑上保存进度。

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

在 Codex 里说“帮我从原来的 GitHub 地址把 Giuge 更新到最新版，装好后告诉我版本号”。如果当初是手动导入技能包，从本页下载新版，再在原来的助手里导入。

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
