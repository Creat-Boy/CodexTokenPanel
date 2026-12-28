# Codex Token Panel

为 Codex Desktop + DeepSeek 官方 API 设计的轻量实时监控面板。它提供两种使用方式：

- 嵌入 Codex 右侧的本地网页仪表盘
- 始终可见的 Windows 底部横排 / 右侧竖排常驻栏

## 功能

- 实时读取 DeepSeek 官方余额
- 显示当前 Codex 会话累计 token、上下文占用和缓存命中率
- 显示输入、未命中输入、输出与思考 token
- 按 DeepSeek 官方非峰谷价格估算当前会话费用
- 每 2 秒更新会话数据，每 30 秒刷新余额
- 支持手动刷新余额
- 底部横排点击展开详情，再点一次收起
- 点击“右侧”切换为右侧竖排卡片，点击“底部”切回横排
- 全局快捷键 `Ctrl+Alt+T` 隐藏或呼出常驻栏

## 数据来源

- DeepSeek 官方余额接口：`GET https://api.deepseek.com/user/balance`
- Codex 会话日志：`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` 中的 `token_usage_record`
- DeepSeek 凭据：服务端运行时从现有 `~/.codex/config.toml` 的 `[model_providers.custom]` 读取

浏览器只接收余额、币种、token 数量、上下文和费用估算。提示词、回答、会话标题与工具内容不会发送给网页。

## 环境要求

- Windows 10 / 11
- Node.js 22+
- Windows PowerShell 5.1（常驻栏使用 WPF）
- Codex Desktop
- 一个可访问 DeepSeek 官方余额接口的 `[model_providers.custom]` 配置

项目没有第三方 npm 依赖。

## 启动本地网页面板

```powershell
cd D:\Codex\Projects\CodexTokenPanel
node server.mjs
```

打开 `http://127.0.0.1:43127`。服务只监听本机回环地址：

```text
127.0.0.1:43127
```

可用接口：

- `GET /api/status`：余额与当前会话用量
- `POST /api/refresh-balance`：立即刷新余额
- `GET /healthz`：服务健康检查

`start-hidden.vbs` 可用于无窗口启动本地服务。

## 启动 Windows 常驻栏

本地服务运行后：

```powershell
wscript .\start-dock.vbs
```

常驻栏会自动寻找最大的可见 Codex 窗口并保持置顶：

- 底部模式：在 Codex 主窗口底部居中显示
- 右侧模式：贴靠 Codex 主窗口右侧并垂直居中

右键菜单支持立即刷新、展开 / 收起和退出常驻栏。退出常驻栏会注销快捷键；再次运行 `start-dock.vbs` 即可恢复。

## 开机自启动

在 Windows“启动”文件夹中创建两个快捷方式即可：

| 快捷方式 | 目标 | 参数 |
| --- | --- | --- |
| Codex Token Panel | `C:\Windows\System32\wscript.exe` | `start-hidden.vbs` 的完整路径 |
| Codex Token Dock | `C:\Windows\System32\wscript.exe` | `start-dock.vbs` 的完整路径 |

两个脚本都会无窗口运行。

## 快捷键

常驻栏注册 `Ctrl+Alt+T`：

- 第一次按下：隐藏
- 再次按下：呼出

如果组合键被其他程序占用，脚本会尝试回退到 `Ctrl+Shift+Alt+T`。Windows 保留了 `Win+T` 与 `Win+Alt+T`，因此没有使用它们。

## 项目结构

```text
CodexTokenPanel/
├── server.mjs                 # 本地 HTTP 服务、余额与会话日志读取
├── public/                    # 右侧网页仪表盘
│   ├── index.html
│   ├── app.js
│   └── style.css
├── dock.xaml                  # WPF 常驻栏界面
├── dock.ps1                   # 常驻栏定位、热键、状态与交互
├── start-hidden.vbs           # 无窗口启动本地服务
├── start-dock.vbs             # 无窗口启动常驻栏
└── package.json
```

## 安全说明

- API Key 不写入本项目，也不会返回给浏览器。
- 本地服务仅监听 `127.0.0.1`，并校验 `Host` 头和同源 CSP。
- 项目不会读取或上传提示词与回答。
- 不要把 `~/.codex/config.toml`、浏览器缓存或运行日志提交到 Git。
- 费用为按公开价格计算的估算值，实际扣款以 DeepSeek 账户余额为准。

## 定价口径

当前会话费用按 `deepseek-flash` 的官方非峰谷价格估算：

| token 类型 | USD / 1M tokens |
| --- | ---: |
| 输入（缓存命中） | 0.003 |
| 输入（缓存未命中） | 0.15 |
| 输出 | 0.60 |

高峰时段或官方价格调整后，估算值会与实际扣款存在差异。页面中的账户余额始终来自官方余额接口。
