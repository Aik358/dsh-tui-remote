# dsh-tui-remote（dsh-tui-reflect-backend）

把官方 **dsh-TUI** 映射到**正在运行的 DeepSeek Harness Desktop / Web Host**（例如桌面 App 的 `http://127.0.0.1:19387`，或通过 Tailscale / SSH 访问的另一台电脑上的 DSH Host）的第三方 Backend 扩展包。

它**使用官方公开扩展点**，**不改官方 `dsh-tui` 或 `@deepseek-ai/dsh` 的任何源码**，也不重写 TUI 界面：
- 通过 `dsh-plugin.json` 的 `contributes["x-dsh-tui"]`（`kind: "Backend"`）声明后端；
- 包根导出 `backend`（`detect` / `open` / `catalog` / `launch`），由 dsh-TUI 在选中该后端时按需加载；
- 走 DSH Host 官方 Remote API（`/api/remote.mux`）通信，与桌面 GUI 共用**同一份会话库与实时状态**。

---

## 1. 使用场景

- **远程 SSH 连回家里的 Windows 主机**：在平板的 SSH 客户端（如 MatePad + Xshell）里用熟悉的 dsh-TUI 界面操作桌面 DSH Host 正在跑的任务、审批工具调用、回答 `ask_user_question`，而不是只能在网页或桌面 GUI 前操作。
- **与桌面 GUI 同步同一会话**：终端里发一句话、切模型、执行 `/compact`，桌面 GUI 里实时同步；离开终端后桌面继续运行。
- **不抢占全局 `dsh` / `dsh-tui`**：`reflect-dsh-tui` 只在子进程内设置环境，不修改全局 PATH、不修改官方 `~/.dsh-tui/kernel.json`。

## 2. 安装

前置条件：本机已安装 Node.js（≥20）与官方 `@deepseek-harness-tui/dsh-tui`（已在 0.22.2 实测），并且目标 DSH Desktop / Web Host 正在运行。

方式 A —— 在官方 `dsh-tui` profile 中安装（推荐，装完可在 `/kernel` 选择器中直接看到 `Reflect`）：

```bash
dsh plugin --profile dsh-tui add github:Aik358/dsh-tui-remote
```

（安装 git 来源插件时 `pnpm` 会在本机调用 `git`，请确保 `git` 与 `node` 均在 `PATH` 中；若遇 DSH 版本兼容提示，按提示使用 `dsh plugin --profile dsh-tui allow-version` 确认。）

或全局安装 CLI 入口（自动获得 `reflect-dsh-tui` 和 `reflect-init` 两个命令）：

```bash
npm install -g github:Aik358/dsh-tui-remote
```

从源码本地安装（适合调试或修改）：

```bash
git clone https://github.com/Aik358/dsh-tui-remote.git
cd dsh-tui-remote
npm install
dsh plugin --profile dsh-tui add "$PWD"
# 生成指向本机实际 Node 路径与包位置的启动命令（自动适配含空格的 Windows 用户名目录）
node init-page.mjs --install-shims
```

> 安装或新增 bundle 后需**重启 dsh-tui**，后端选择器里才会出现 `Reflect`（官方机制约定）。

## 3. 初始化与启动

```bash
# 1) 交互式选择要连接的 Host 地址与本地 dsh 包路径（只写用户自己的 ~/.dsh-tui-reflect/reflect-config.json）
reflect-init

# 2) 启动官方 dsh-TUI 并直接映射到 reflect 后端（连接当前桌面 Host）
reflect-dsh-tui

# 也可显式使用官方参数
dsh-tui --backend reflect
```

也可以直接在环境变量里指定目标 Host（适合远程 SSH 连另一台机器）：

```bash
# 远端主机在 Tailscale 内网或 SSH 端口转发下可达时：
DSH_TUI_REFLECT_URL=http://<你的主机地址>:19387 reflect-dsh-tui
# 或用 SSH 本地端口转发后连本机回环（更安全，推荐）：
# ssh -L 19387:127.0.0.1:19387 user@your-host  然后在本地运行 reflect-dsh-tui
```

### 跨机器 / 跨用户自动适配说明

- 所有个人配置只写入 `~/.dsh-tui-reflect/reflect-config.json`（可用 `DSH_TUI_REFLECT_CONFIG_HOME` 或 `DSH_TUI_REFLECT_CONFIG` 指定位置）。**仓库与代码内不包含任何特定机器的用户名、盘符、IP 或 Token。**
- 本地 `dsh` Host 包目录与 `dsh-tui` 入口通过 `resolveActiveConfig`、环境变量 `DSH_TUI_REFLECT_DSH_BIN`、`DSH_HOME`、当前 `PATH`、`node_modules` 与 `os.homedir()` 动态发现，不写死 `C:\Users\...` 或固定盘符。
- `reflect-init --install-shims` 会把生成的启动脚本指向**当前机器的 `process.execPath` 与当前包的绝对路径**，即使安装路径包含空格（如 Windows 用户名含空格）也能正常执行。
- 鉴权：连接本机回环 `127.0.0.1` 时，默认读取 `~/.dsh/.credentials.yaml` 中的 `client-connection/browser-session` secret 在内存中计算官方 `dsh-auth-*` HMAC Cookie（与官方 Web 客户端同一算法，不修改凭据文件，也不打印 secret）；远程 Host 若启用了自有网关鉴权，请走 SSH 端口转发或本机回环转发方式连接。

## 4. 键盘兼容层（`reflect-dsh-tui` 专用）

远程 SSH + Windows ConPTY 环境下，实测发现官方 dsh-TUI 输入层有几类问题（已在官方 0.22.2 原版上复现，详见上游报告与 PR 分支）：

1. **方向键拆包导致草稿被清空或残留 `[D`**：方向键序列 `ESC [ D` 被拆成两次网络读（实测间隔 115ms 以上）时，Ink 在 50ms（`NORMAL_TIMEOUT`）后先把 `ESC` 当成独立 Esc 键派发——而 `PromptInput` 收到单按 Esc 会清空输入框草稿（运行中则是打断回合）。
2. **Esc 后紧跟打字触发误键**：输入法用 Esc 取消候选窗后紧接着敲拼音或中括号，若裸 `ESC` 与后续字节被盲目拼接：`ESC`+`]` 会进入终端 OSC 字符串模式**吞掉后续中文输入**；`ESC`+`[a` 会被 Ink 映射为**上方向键**，进而在 `PromptInput` 里**用历史消息覆盖当前正在输入的草稿**；`ESC`+字母会变成 `Alt+字母`（`meta=true`）导致该字母被丢弃。

`reflect-dsh-tui` 启动子进程时通过 `NODE_OPTIONS=--import=<本包>/src/stdin-guard.mjs` 挂载一个**仅作用于自身子进程**的 TTY 输入守卫（不修改任何官方文件，不影响直接运行的 `dsh-tui`）：
- 扣留裸 ESC 最长 350ms 等待拆包序列，仅对**白名单真实终端按键/鼠标序列**（方向键、Home/End、修饰方向键、SGR 鼠标等）完成跨包拼接；
- 拼接超时或遇到非白名单输入时，输出**自终止的 CSI-u Escape（`\x1b[27u`）**（经 Ink 解析与原生超时 flush 逐字段一致）再跟原始字符，**绝不会**拼出 OSC 黑洞、上方向键或 Alt 吞字；
- 开启 bracketed-paste 的粘贴正文 100% 原样直通。

## 5. 能力矩阵与已知限制（诚实说明）

**已在真实环境（桌面 DSH Host + 官方 dsh-TUI 0.22.2）验证**：
- 连接本机桌面 Host、显示 `▸ Reflect` 后端、模型与推理强度显示（如 `kimi-k3.2-flash · Max`）；
- 会话列表、`--resume` 历史分页与实时流式回复、中文输入输出；
- `/compact`（远端 `commands/execute`）、`/model`、`/effort`、`/permission` 切换；
- 审批面板（允许一次 / 拒绝）与 `ask_user_question` 提问面板回传；
- `/agents`（子代理）与 `/jobs`（后台任务）真实数据读取；子代理卡片默认折叠为原生工具卡，`Ctrl+O` 原位展开。

**已知限制 / 降级**：
- `rewind`（回退）仅回退对话分支（基于远端 `session/fork`），**不回滚磁盘文件**。
- 切换 Host 地址后需在新 Host 上重新选择会话（不同 Host 的 `sessionId` 不通用）。
- 不属于当前 TUI 会话的后台审批/提问 waterfall 会自动回复 `{kind:"next"}` 交还给桌面 GUI 等其它应答者，避免后台挂起。
- **未验证 / 未支持**：
  - 尚未在 macOS / Linux 原生终端真机做过人工交互复测（代码仅使用跨平台 Node API，理论兼容）；
  - 尚未验证连接开启非本机 Cookie 鉴权的远端公网 Web Host（推荐用 SSH 端口转发或 Tailscale 内网直连）；
  - React/Web-only 插件面板（图表、Canvas 等 Web 专属组件）不在 TUI 内渲染，按 host-only 处理。

## 6. 测试

```bash
npm test
```

包含 3 组纯 Node 测试（无需测试框架、不含个人路径）：
- `tests/test-stdin-guard.mjs`：26 个场景 + 80 轮随机混合 fuzz，把 guard 输出喂给**官方 `dsh-tui` 原样提取的 Ink 分词器与 `parseKey`**（`tests/fixtures/ink-parse-verbatim.mjs`，MIT，来源见 `THIRD_PARTY_NOTICES.md`），回放 `PromptInput` 草稿/历史模型验证。旧版 v1 guard 在同一套测试下挂 8 项（`nihao` 变 `ihao`、输入 `[abc]` 触发历史覆盖草稿、`[Mabc` 被鼠标序列吞掉等）。
- `tests/test-init-wizard.mjs`：15 个配置读写、优先级、扫描与非交互/交互流程用例。
- `tests/test-shims.mjs`：验证含空格路径下生成的启动脚本真实可执行、传参正确。

## License

MIT（见 `LICENSE`）。
