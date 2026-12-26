# <img src="assets/kit/magkit.png" width="38" alt="" align="absmiddle"> 子弹匣 · MagKit

在 Orca 状态栏查看多个 API 账户的余额，余额偏低时收到提醒。打开右侧栏就能分别切换 Claude Code 和 Codex 代理，两者可以同时使用。

## 安装

适用于 Orca 1.4.300 及以上版本。使用 Orca CLI 安装公开发布版。

```sh
orca plugin install gkvbum/orca-api-pet
```

安装时请核对发布者 `gkvbum` 和权限提示。插件以受信任的 Node.js 进程运行，具有当前系统用户的文件访问权限。它使用插件独立存储、加密密钥存储、插件设置和桌面通知。

本地开发版 `local.api-pet` 和 GitHub 版 `gkvbum.api-pet` 的账户、密钥和设置相互独立，但都能写入同一套 CLI 配置文件。请只用其中一份管理代理。

## 余额和预警

- 在右侧栏打开「子弹匣 · MagKit」，点击右上角的弹药箱「添加代理」。如果只需要查询余额，请选择「仅余额查询」。
- 支持 OpenAI 兼容账单接口、APINebula、DeepSeek、OpenRouter、SiliconFlow、Moonshot 和自定义 JSON 接口。请使用可信的 API 地址。
- 状态栏显示已监控账户的整数余额，相邻的同类型账户共用一个 Claude 或 Codex 标签。查询失败时保留上次成功余额并显示 ⚠。悬停查看状态，点击刷新所有已监控且已配置密钥的账户。
- 「放哨」控制账户的余额监控。彩色望远镜表示开启，灰色表示暂停。用扳手编辑账户，删除操作在编辑页内，需再次确认。余额偏低时金额标红，查询失败时卡片显示错误信息。
- 弹匣每满 50 美元或 50 元人民币显示一发，不换汇。最多画十发，悬停在弹匣上可查看总数和预警金额。空槽表示不足一发，未取得余额时不显示弹匣。
- 「最后一颗子弹」是预警线，取全局和账户阈值中的较高值。弹匣将预警金额除以 50 后向上取整，至少标红一个位置，最多十个。红色空槽不计入余额。余额首次降至该金额或以下时可发送桌面通知。
- 在 Orca 设置 → 插件 → 子弹匣 · MagKit 中调整自动刷新、刷新间隔、全局预警线、通知和账户名称显示。编辑账户时也能修改全局刷新间隔。

## 状态栏品牌 Logo

默认显示 Codex 和 Claude 文字。要换成随主题变色的单色 Logo，请先配置插件字体。

1. 打开 Orca 设置 → 外观 → 界面字体。保留原有字体，用英文逗号在末尾追加字体列表中以 `Sentinel Marks` 开头的完整名称。以默认字体 Geist 为例，按安装来源选用下方一行。
   - GitHub 版用 `Geist, Sentinel Marks (gkvbum.api-pet)`
   - 本地开发版用 `Geist, Sentinel Marks (local.api-pet)`
2. 按 Tab 保存。在 Orca 设置 → 插件 → 子弹匣 · MagKit 中打开「状态栏显示品牌 Logo」。余额旁会显示单色子弹。超过十发或空间不足时改用数量，必要时优先保留金额。悬停时仍显示品牌名称和账户详情。

若看到方框，请关闭此开关恢复文字，再核对字体名和插件来源。卸载时可从界面字体中移除追加的那一项。

## 代理切换

**Claude Code 和 Codex 可以同时开启，每种类型只能启用一个账户。** 切换同类型账户只替换该类型的配置。关闭一种代理不会关闭另一种。余额监控开关独立于代理开关。

- 新建带 AI 类型的账户并选择「保存并应用」会写入对应配置。切换已有账户时，点击子弹并确认上膛。彩色子弹表示已上膛，再次点击即可退膛。上膛期间枪口持续闪动，仅表示代理启用，不代表正在请求接口或消耗余额。系统启用减少动态效果时静态显示。修改当前账户的密钥、地址或模型也会更新配置。
- Claude Code 使用 `~/.claude/settings.json` 下的 `env`，写入地址、令牌和所选模型映射。关闭时移除相关环境变量。
- Codex 使用 `~/.codex/config.toml` 下的 `model_providers.custom`，写入地址、令牌和所选模型。关闭时恢复 `model_provider = "openai"` 并移除相关代理字段。
- 启用代理会将密钥写入 CLI 的本地配置文件。配置文件及旁边的 `.api-pet.bak` 和 `.api-pet-original.bak` 备份可能含明文密钥，请妥善保管。关闭代理会清理代理字段，不会自动恢复旧备份。

## 开发

```sh
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin shot . --status-bar          # 需要 Orca 桌面窗口
```

HTML 面板的交互测试使用模拟账户，所有浏览器请求都由本地测试拦截。开发环境提供 TypeScript、Playwright 和对应的 Chromium 后，在仓库根目录运行 `node tests/panel-smoke.mjs`。

加载为开发插件：

```sh
orca plugin dev watch . --json
```
