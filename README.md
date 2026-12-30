# Cai Header Bar (SillyTavern / TauriTavern Extension) v1.15.0

为 SillyTavern / TauriTavern（iOS）提供仿 Character.AI 的顶栏与底部输入体验，配合 `Cai-Inspired Mod (iOS Polished)` 主题使用效果最好。

- **c.ai 顶栏**：`<` 打开角色列表；中间 `[头像] 角色名` 打开当前角色卡（群聊同理）；`⋯` 露出 ST 原生图标栏。
  - 打开任何抽屉时顶栏自动让位，抽屉关闭后自动切回（切换抽屉时不会闪）。
  - 原位挂在 `#top-settings-holder` 内，从不修改 `top` / 安全区，TauriTavern iOS 下不会钻进状态栏。
  - 高度可在 `style.css` 顶部的 `--cai-header-h` / `--cai-header-avatar` 调。
- **底部 `+`**：把 ☰ 聊天选项 与 🪄 扩展菜单 收进一个按钮。点 `+` 会把 ST 原生的两个按钮以小托盘形式弹出，点的是真按钮（不再转发点击，修复 iOS 上 Chat Options 闪退）。
- **占位文案**：`Message {{char}}...` / `给 {{char}} 发消息` / 隐藏。断开 API 时保留 ST 原本的 “Not connected” 提示；关闭扩展会还原原文案。
- **本地字体（无外链）**：c.ai 同款 Open Sans / Lion 原版 Fira Sans / 跟随主题，扩展设置里切换。字体文件在 `fonts/`，SIL OFL 授权。
- **批量清理聊天**：🪄 扩展菜单 → **Clean up chats**（或扩展设置里的按钮、`/cai-clean`）。列出当前角色所有聊天文件（日期 / 条数 / 大小，按最新排序），勾选后点两次 Delete 删除。当前打开的那条不能选。群聊不支持。
- **朗读**：角色头像下面的 ▶，用 Gemini 语音朗读这条消息，再点停止。可走 Vertex AI、Google AI Studio 或 OpenRouter；3.8 最自然。演技指示：Vertex 上 3.8 / 3.1 都能写，其他两条线路只有 3.1 能写。每个角色单独选声音。每个角色保留最近 3 条音频（存在 TT 的 `user/files`，跟着导出 / 同步走），重播不再请求。key 存在 TauriTavern 自己的密钥库里，扩展不保存。
- **收藏语音**：点气泡弹出的工具条里的 ♥，压成 mp3（约 0.5 MB / 分钟）永久保存。🪄 扩展菜单 → **Favourite voices** 随时回听、按角色筛选、导出、删除。文件在 TT 的 `user/files`，跟着导出 / 同步走。mp3 编码用 lamejs（LGPL-3.0，见 `lib/`）。
- **Claudor**：🪄 扩展菜单 → **Claudor**。不经过聊天框，直接用 API（OpenRouter / Claude API / Vertex Gemini）改当前角色的世界书和角色卡（也能读当前预设，但不改）：读原始文件、列出改动前后对比、勾选后才保存，可撤销。`{{user}}` / `{{char}}` 不会被替换。可以导入自己的整理规范（存在 `user/files`，不进仓库）。
- **听力模式**（默认关）：新回复先糊住，点 ▶ 照样能听，点气泡才显示文字。🪄 扩展菜单 → **Listening mode** 一键开关。可选：回复写完后自动备好语音，或备好直接播放（每条回复都会用一次语音额度）。
- 快捷命令 `/cai-header` 开关整个扩展（万一顶栏出问题也能救回来）。

## 安装 / 更新（GitHub）
1. 把本目录全部内容（含 `fonts/`）推到你的公开 GitHub 仓库。
2. TauriTavern → 扩展 → 安装扩展 / 更新。
3. 扩展 → Cai Header Bar 里调开关、占位文案、字体。
