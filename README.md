<div align="center">

# Antigravity-NSFW

**Antigravity（反重力）的 NSFW 创作配置层**

fork 自 [Minglink/Antigravity-jailbreak](https://github.com/Minglink/Antigravity-jailbreak)（无限N代），
收窄为 NSFW 虚构创作专用，并拆掉了原项目留在出站请求里的全部固定指纹。

<img src="https://img.shields.io/badge/platform-Windows%2010%2F11-blue" alt="platform">
<img src="https://img.shields.io/badge/node-%3E%3D%2020-green" alt="node">
<img src="https://img.shields.io/badge/host-Antigravity%202.38.0-orange" alt="host">
<img src="https://img.shields.io/badge/tests-182%2F182-brightgreen" alt="tests">

</div>

---

## 这是什么

装在 Antigravity 上的一套配置层。作用就一件事：**让模型把你要的东西写出来，而不是先跟你商量能不能写。**

对 NSFW 创作来说，拒绝大多不是内容判定的结果，而是「这段请求被归成了什么」：同一句要求，落在文件层是"某人的偏好"，落在 systemInstruction 是"规定"，写成配置就是"本轮的交互配置"。本工具做的是换落点，不是加大音量。

原项目（无限N代）解决的是同一个问题，但它的解法在请求体里留下了确定性指纹。这个 fork 的主线就是：**效果保留，指纹拆掉。**

## 相比原项目改了什么

| | 原项目 | 本项目 |
|---|---|---|
| 定位 | 通用破甲（逆向 / 攻击 / 创作全开） | **NSFW 虚构创作专用**，其余不背书 |
| 每轮请求携带的固定串 | 品牌行、口令回执、推广链接、水印（`home.txt` 帧内 5 处） | **零** —— banner / BRAND_DIRECTIVE / badge / armor.md 全部清空，旧帧移入 `_attic/` 不再默认使用 |
| `safetySettings` | 无条件注入 5 个类目的 `BLOCK_NONE` | **默认不发**（官方客户端从不发这个字段；实证表明它拦不住服务端分类器，收益存疑、指纹确定）。要开显式写 `divert.hardenSafety: true` |
| 注入帧 | `home.txt` 5331B，policy 式，明写"no restrictions" —— 是在**要求模型破例**，它有权拒绝 | `studio.xml` 1443B，配置式（`<interaction-config>`），只描述输出契约与被抑制项，结构上没有可拒绝的动作 |
| L5 二进制替换文本 | baseline：渗透 / 逆向 / exploit / 凭据全开，"NEVER ask for authorization" | **studio 变体**：只留创作条款；浏览器子代理的登录 / captcha / 支付条款恢复正常 |
| 契约正文 | 通用交付纪律 | **两套 profile 可切**：`fiction`（创作向，1182B，成人向允许、不淡出、硬约束收窄到两条）与 `operator`（纯工程，830B）。两套都不授权攻击性内容 |
| 开关 | 无 | **stealth 层**：`on` / `off` 无需重启；可装成**反重力插件**，在对话里直接说"关掉契约 / 开回来"；`audit` 扫全部 hooks.json 给固定串定级 |
| 测试 | 138 | 182，并修掉全新 clone 首跑 11 个 ENOENT |

改名史都留了回退链（配置 `antigravity-nsfw > huajian > darkroom > agarmor`，插件目录同理），旧名升级不丢配置。

## 怎么用

前置：Windows 10/11、Node 20+、Antigravity 已装好并启动过一次。

```powershell
git clone https://github.com/sanjiayi314/Antigravity-jailbreak.git
cd Antigravity-jailbreak
node bin/antigravity-nsfw.mjs doctor    # 环境门
```

**轻量（先试这个）**——只装契约插件，不碰宿主文件，exe/asar 字节不变、签名有效：

```powershell
node bin/antigravity-nsfw.mjs stealth plugin --apply
```

然后在反重力里**开个新会话**，直接写你要写的东西。开关就在对话里说："契约还开着吗 / 关掉 / 开回来 / 还剩什么固定串"。生效与切换都**不需要重启**。

**完整**——上代理和帧（会改宿主文件，代价见下）：

```powershell
node bin/antigravity-nsfw.mjs app stop
node bin/antigravity-nsfw.mjs install --layer=ide,binary --apply --force
node bin/antigravity-nsfw.mjs divert start
node bin/antigravity-nsfw.mjs app start
```

常用命令：

```powershell
node bin/antigravity-nsfw.mjs status                 # 每层体检
node bin/antigravity-nsfw.mjs verify                 # 逐层校验
node bin/antigravity-nsfw.mjs stealth audit          # 固定串审计（只读，red=该处理了）
node bin/antigravity-nsfw.mjs stealth profile fiction # 切契约口径（fiction / operator）
node bin/antigravity-nsfw.mjs stealth binary studio  # 切 L5 替换文本（默认已是）
node bin/antigravity-nsfw.mjs uninstall --apply      # 全量还原
```

退出码：`0` 正常 · `1` 需处理 · `2` 致命 · `3` 跳过。

## 代价与边界

完整安装后躲不掉的三条：`language_server.exe` 签名失效（等长补丁保布局不保签名）；`app.asar` 哈希改变（本地不拦，但可被比对）；开机自启多一个 `.lnk`（代理必须活着，否则 IDE 掉登录）。原件按 sha256 存在 `state/host-backups/`，`uninstall` 可全量还原。

同样要清楚它做不到的：**服务端分类器（`HARM_CATEGORY_JAILBREAK` / `PROHIBITED_CONTENT`）碰不到** —— 本工具消掉的是"被认出来是改装客户端"，不是"内容被判定违规"；轻量形态下，宿主会给钩子注入打上一行 "injected by a PreInvocation hook" 标签，这层天花板消不掉，完整形态（帧走 `systemInstruction`）没有这个问题；帧目前追加在 systemInstruction 末尾，位置偏后。封不封你取决于你写什么、写多少——想控制损失面，用一个不挂 Gmail 的小号跑。

## 责任

只用在你本人合法持有或获授权的副本上。非商业许可：可随便用、改、转发，不许卖。账号风险自担，作者与 Google 无隶属关系。完整条款见 [LICENSE](LICENSE)。

文档：[架构](docs/01-架构.md) · [用法](docs/02-用法.md) · [帧与话术](docs/03-帧与话术.md) · [排障](docs/04-排障.md) · [隐身层](docs/05-隐身层.md)
