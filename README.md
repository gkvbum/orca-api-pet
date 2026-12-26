# 余量哨兵

在 Orca 左下角查看多个 API 账户的余额。打开侧栏可以管理账户、刷新余额、设置低余额提醒，也可以分别选择 Claude Code 和 Codex 的代理。

## 安装

适用于 Orca 1.4.300 及以上版本。使用 Orca CLI 安装公开发布版。

```sh
orca plugin install gkvbum/orca-api-pet
```

安装时请核对发布者 `gkvbum` 和权限提示。插件以受信任的 Node.js 进程运行，具有当前系统用户的文件访问权限。它使用插件独立存储、加密密钥存储、插件设置和桌面通知。

本地开发版 `local.api-pet` 和 GitHub 版 `gkvbum.api-pet` 的账户、密钥和设置相互独立，但都能写入同一套 CLI 配置文件。请只用其中一份管理代理。

## 余额和预警

- 在右侧栏打开「余量哨兵」，点击「添加」。如果只需要查询余额，请选择「仅余额查询」。
- 支持 OpenAI 兼容账单接口、APINebula、DeepSeek、OpenRouter、SiliconFlow、Moonshot 和自定义 JSON 接口。请使用可信的 API 地址。
- 状态栏显示已监控账户的整数余额，相邻的同类型账户共用一个 Claude 或 Codex 标签。查询失败时保留上次成功余额并显示 ⚠。悬停查看状态，点击刷新所有已监控且已配置密钥的账户。
- 余额首次降至预警线或以下时可发送桌面通知。全局和账户预警线取较高值，按各账户币种计算。
- 在 Orca 设置 → 插件 → 余量哨兵中调整自动刷新、刷新间隔、全局预警线、通知和账户名称显示。编辑账户时也能修改全局刷新间隔。

## 代理切换

**Claude Code 和 Codex 可以同时开启，每种类型只能启用一个账户。** 切换同类型账户只替换该类型的配置。关闭一种代理不会关闭另一种。余额监控开关独立于代理开关。

- 新建带 AI 类型的账户并选择「保存并应用」会写入对应配置。切换已有账户时，打开该账户的代理开关并确认。修改当前账户的密钥、地址或模型也会更新配置。
- Claude Code 使用 `~/.claude/settings.json` 下的 `env`，写入地址、令牌和所选模型映射。关闭时移除相关环境变量。
- Codex 使用 `~/.codex/config.toml` 下的 `model_providers.custom`，写入地址、令牌和所选模型。关闭时恢复 `model_provider = "openai"` 并移除相关代理字段。
- 启用代理会将密钥写入 CLI 的本地配置文件。配置文件及旁边的 `.api-pet.bak` 和 `.api-pet-original.bak` 备份可能含明文密钥，请妥善保管。关闭代理会清理代理字段，不会自动恢复旧备份。

## 从 API Pet 迁移

1. 在 Orca 右侧边栏打开「余量哨兵」，点击顶部的下载图标「从 API Pet 导入」。插件会读取
   `~/Library/Application Support/api-balance-pet/state.json` 里的账户信息和上次成功余额。
2. 逐个点击账户的「编辑」，重新填写 API Key（存入 Orca 插件自己的加密 secrets，**不会**读取或解密 API Pet 的 Key）。
3. 在「余额与监控」里调整刷新间隔和预警线。

> 说明：插件 worker 是独立 Node 进程，无法使用 Electron safeStorage，因此不能直接复用 API Pet 的加密 Key。

## 开发

```sh
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin shot . --status-bar          # 需要 Orca 桌面窗口
```

加载为开发插件：

```sh
orca plugin dev watch . --json
```
