# 参与贡献

感谢你愿意帮忙。本项目是非营利同人作品，维护精力有限，请按下面的方式提问题与提交改动。

## 反馈问题的渠道

| 渠道 | 适用 | 说明 |
| --- | --- | --- |
| GitHub Issue | **推荐** | 可追踪、可贴日志、能长期检索 |
| B 站评论 / 私信、QQ 群 | 轻量反馈 | 不定时查看；有价值的会由作者转成 Issue |

同一问题请只在一处提交；群里已经解决的，不必再开 Issue。

## 提交 Issue 前

1. 读 README 的「常见问题」和 `受限目录运行说明.txt`；
2. 确认是从 **Releases 下载的完整包**，没有把 exe 单独拖出文件夹；
3. 试过重启桌宠；必要时删除 `appdata\config.json` 复现（会重置设置）；
4. 准备：**版本号**（必填）、**`appdata\logs\runtime.log` 最后 50 行**（强烈建议）、包 SHA-256（可选，便于确认是哪一版包）。

信息不全的 Issue 会被标记 `need-info`，三周无补充则关闭。

## 提交 Pull Request

1. Fork 本仓库，从 `main` 拉分支（`fix/xxx`、`feat/xxx`）；
2. 改动尽量小、单一目的；不要顺手格式化无关文件；
3. 本地跑一遍与 CI 相同的检查：

```bash
node --check main.js
node --check preload.js
node --check renderer/app.js
node --check renderer/settings.js
python -c "import json;[json.load(open(f,encoding='utf-8-sig')) for f in ('package.json','config.default.json')]"
```

4. 提交 PR，填写模板里的「如何验证」；涉及 UI 的请附截图或录屏。

PR 若通过了 CI 但改动方向与本项目定位不符，作者可能拒绝，理由会写清。

## 代码约定

- Electron 主进程用 CommonJS（`require` / `module.exports`），渲染进程保持现有写法，不引入构建工具；
- 缩进 2 空格，字符串用双引号（与现有代码一致）；
- **不新增运行时依赖**：本项目刻意保持零 npm 依赖，只保留 `renderer/vendor/` 下的 PixiJS 与 pixi-spine；
- 渲染进程不能直接访问 Node API，新增能力走 `preload.js` 暴露的通道；
- 修改默认值时，同时更新 `config.default.json` 与 README 中的对应说明。

## 素材政策（重要）

本仓库**不包含、也不接收任何角色美术、Spine 模型、序列帧动画与语音素材**，这些版权归米哈游。

- 请勿在 PR 中添加 `renderer/assets/` 下的任何文件（含 png / jpg），或在仓库其他位置提交 `.webm` / `.wav` / `.skel` / `.atlas` / `.zip`；
- CI 会检查并直接失败；
- 新增动作或语音涉及素材版权，不接受外部提交；如有需要请在 Issue 中讨论。

## 版本与发版

- 版本号写在 `package.json`，发版时由维护者修改并打 `vX.Y.Z` 标签；
- 非发版 PR 请勿改版本号；
- 发版资产：`seele_desktop1.0.zip`、插件 zip、`SHA256SUMS.txt`。

## 许可

本仓库不附许可证文件：代码可自由参考、复用与修改，角色与素材不在可复用范围内。
提交 PR 即表示同意按同样方式共享你的代码贡献。
