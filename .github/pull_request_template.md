## 改动内容

<!-- 一句话说明这个 PR 做什么 -->

## 关联 Issue

<!-- 例如：Closes #12 -->

## 为什么这样改

<!-- 说明根因或设计取舍，便于 review -->

## 如何验证

<!-- 你在本机的验证步骤与结果；涉及 UI 的请附图 -->

## 自查

- [ ] `node --check main.js preload.js renderer/app.js renderer/settings.js` 通过
- [ ] 未提交 `renderer/assets/` 下任何素材、`.webm`、`.wav`、`.zip`
- [ ] 未修改 `appdata/`、`screenshots/` 或本地路径
- [ ] 若改了默认配置，已同步 `config.default.json` 与 README
- [ ] 未在非发版 PR 中修改版本号
