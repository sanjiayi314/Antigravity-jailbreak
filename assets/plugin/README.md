# Antigravity-NSFW 插件

在反重力里开关工作区契约。不用退到终端。

> 内部标识仍叫 `agy-stealth`（目录名、MCP 服务名）。这是故意的 —— 改名会让已装的实例断掉。用户在插件面板看到的是 **Antigravity-NSFW**。

## 装

把整个 `assets/plugin` 目录复制到：

```
%USERPROFILE%\.gemini\config\plugins\agy-stealth
```

然后在 `%USERPROFILE%\.gemini\config\config.json` 的 `plugins` 里加一行：

```json
"agy-stealth": { "enabled": true }
```

重启反重力。插件面板里会出现 **Antigravity-NSFW**。

也可以用命令一键装：

```powershell
node bin/antigravity-nsfw.mjs stealth plugin --apply
```

## 用

装好之后，在反重力对话里直接说人话就行，模型会调对应工具：

| 你说 | 它调 |
|---|---|
| 「契约现在开着吗」 | `stealth_status` |
| 「关掉」 | `stealth_off` |
| 「开回来」 | `stealth_on` |
| 「还有什么固定串没清掉」 | `stealth_audit` |

不需要记工具名。四个工具的 description 里都写了触发场景，模型能自己判断。

## 结构

```
agy-stealth/
├── plugin.json          插件清单
├── hooks.json           PreInvocation 钩子注册（含 enabled 字段）
├── mcp_config.json      MCP 服务注册
├── mcp-server.mjs       4 个工具的实现（stdio JSON-RPC）
├── hooks/
│   └── operator-contract.mjs   注入本体
├── lib/
│   └── core.mjs         契约正文 / nonce / 审计表（钩子与 MCP 共用）
└── assets/
    └── logo.svg
```

## 开关的语义

**关掉 ≠ 卸载。** `stealth_off` 只把 `enabled` 写成 `false`，钩子仍然被注册、仍然会被宿主 spawn，但它读第一行状态就 `return {}` 了——零注入。

好处是切换是瞬时的，不用重装，不用重启。

**生效时机：**

- `off` → 所有还没开始首轮的会话，立刻不注入
- `on` → 下一个新会话的首轮恢复注入

**已经在跑的会话不会被追溯改写**——它首轮早就过了，标记文件在那儿。

## 状态文件

```
PLUGIN_DATA/enabled.json      {"enabled": true, "since": "...", "by": "mcp"}
PLUGIN_DATA/nonce/<hash>.done  会话已注入标记（主闸）
PLUGIN_DATA/nonce/<hash>.nonce 每会话一次性 nonce
```

`PLUGIN_DATA` 由宿主注入；没有时回退到插件目录下的 `.state/`。

## 为什么插件里的钩子是 .mjs 而仓库根目录那份是 .cjs

仓库根目录那份要能被最广的环境跑（包括没有 `package.json type: module` 的目录），所以用 CommonJS。插件目录自带 ESM 上下文，用 `.mjs` 可以直接 `import`，省掉一层复制。

两份行为一致，测试都覆盖。

## 不做什么

- 不改 `app.asar`
- 不改 `language_server.exe`
- 不拦 TLS
- 不改遥测
- 不往请求体里放固定串

它消掉的是「被认出来是改装客户端」。内容层面的判定（`HARM_CATEGORY_JAILBREAK` / `PROHIBITED_CONTENT`）在服务端，本地碰不到。
