# HANDOFF — pi-deepseek-harness-anchor 视频介绍交接文档

> 用途：录制介绍本插件的视频前的完整上下文交接。新会话读这份文档即可接续。
> 生成时间：2026-08-16 · 生成会话：01a00754（Agentspace）

---

## 1. 一句话定位

**pi-deepseek-harness-anchor** 是一个 pi 扩展，在 pi 生态里复现 DeepSeek Harness（DSH）的**轨迹锚定（trajectory anchoring）**效果：让 DeepSeek V4 Pro/Flash 在通用 agent 环境里走出 harness 级别的行为轨迹——首轮立即行动、深度推理、长时自主迭代，而不是标准模式下的大段前置规划 + "let me" 式迟疑。

- npm：`pi-deepseek-harness-anchor@0.1.0`（已发布）
- GitHub：`lertian/pi-deepseek-harness-anchor`（public，tag v0.1.0）
- 安装：`pi install npm:pi-deepseek-harness-anchor` 或 `pi install git:github.com/lertian/pi-deepseek-harness-anchor@v0.1.0`

## 2. 核心机制（视频的"原理"部分）

**锚定 = 控制第一个请求的三个条件**（参考项目复现实验的结论）：

1. **System prompt 替换为 Minimal persona**：`You are a helpful software engineer assistant.`
2. **工具面收窄到 Minimal 对**：`bash` + `str_replace_editor`（自定义实现，schema 与 DSH 兼容）
   - 实测数据（dsh-anchored-standard issues #6/#11）：Minimal 工具对锚定成功率 **5/5**，其他工具 schema **0/11**；有 skill catalog 注入时锚定 **0/9**
3. **durable 提升信号后放开**：工具全量恢复，会话进入正常工作状态

**双通道策略**：

| | Flash（deepseek-v4-flash） | Pro（deepseek-v4-pro） |
| --- | --- | --- |
| 参考来源 | dsh-routing-suite / v4-flash-godmode（Router Standard w7 最优解） | dsh-anchored-standard |
| 提升条件 | 首次 tool call | 首次 tool call **或**首个 assistant message（先到为准，对应参考的 `promoteOn: 'either'`） |
| 近场引导 | 模糊任务（非 build 非 fix）时注入分类/深度思考引导 | 无 |
| compaction | 不重新锚定 | 重新锚定一次（epoch 感知） |

**模型匹配**：contains 规则（`g-deepseek-v4-flash`、`ailab/g-deepseek-v4-pro` 都能命中；`deepseek-chat`、`gpt-5` 不会）。非目标模型**零影响**（不动 system prompt、不动工具、不显示状态栏）。

**用户控制**：状态栏 `anchor:flash/anchoring`；`/deepseek-anchor status|rearm|promote|off|on`；配置文件 `~/.pi/agent/deepseek-anchor.json`（全局）与 `.pi/deepseek-anchor.json`（项目）。

## 3. 实测证据（视频的"效果"部分，最强素材）

### 会话 A：Pro 通道（`01a007c6`，任务：3D 弹球机物理游乐场）

```
STATE anchoring | strategy=pro  reason=model-select
STATE promoted  | strategy=pro  reason=assistant-message
```

- 首轮思维仅 **1,511 字符**，以 "We need to build..." 开头、"Let's inspect environment." 收尾，**当轮即发起 bash 调用**——正是参考实测的 Minimal 轨迹特征（零 "let me" 开头）
- **决定性证据**：首轮思维里模型主动说 *"Context mode active with tools ctx_*? But we have bash and str_replace_editor. We don't have those tools available"* ——它察觉全局指令提到的工具和实际可用工具对不上，证明工具收窄真实生效
- 提升后：单轮 **153,062 字符**深度思维（精确到坐标/角度/约束的数学设计）
- 最终产出 marble-machine 项目，**453 条助手消息**的长时自主工作

### 会话 B：Flash 通道（`01a00949-986f`，任务：单文件 HTML 黑洞视觉奇观）

```
06:36:53 STATE anchoring | strategy=flash reason=session-start
06:42:26 STATE promoted  | strategy=flash reason=tool-call
```

- 首轮 **115,642 字符**深度思维（约 5.5 分钟）后才开始行动
- 之后 45 分钟自主迭代：bash×76（49 条不重复）、str_replace_editor×17，循环模式是 Playwright 截图 → PIL/numpy 像素分析 → 调 GLSL 着色器
- **有意思的发现**：提升后 22 个工具全量恢复，但模型后续 92 轮自愿只用 bash/editor/read——锚定轨迹自持，没有出现参考项目担心的 "let me" 回潮

### A/B 对照（同任务，无扩展，会话 `01a007bc`）

- 对照组首轮思维 **8,687 字符**（锚定组的 5.7 倍）：引擎对比、测试策略、布局数学的"建筑师式"长篇前置规划
- 对照组无任何工具收窄意识；锚定组有明确的"我们只有 bash 和 editor"认知

### 会话文件位置（视频可展示原始证据）

```
~/.pi/agent/sessions/--Users-lertian-Agentspace--/
  2026-08-15T23-34-01-464Z_01a007c6-....jsonl   (Pro, 弹球机)
  2026-08-15T23-22-41-206Z_01a007bc-....jsonl   (对照组, 同任务无扩展)
  2026-08-16T06-36-53-231Z_01a00949-986f-....jsonl (Flash, 黑洞)
产出物：/Users/lertian/Agentspace/marble-machine/、/Users/lertian/Agentspace/blackhole.html
```

## 4. 研究基础（视频的"出身"部分）

参考仓库（克隆在 `~/Agentspace/tmp/pi-anchor-research/`）：

| 仓库 | 贡献 |
| --- | --- |
| `dsh-anchored-standard` | Pro 锚定标准；Minimal 工具对复现数据（5/5 vs 0/11）；`promoteOn: 'either'`；resident 工具层；compaction epoch |
| `dsh-routing-suite` | Router Standard；行为沿 react↔spec 轴三带坍塌理论；w7 实测最优 |
| `v4-flash-godmode-opencode-go` | Flash weak 模式 persona（WEAK_FLASH 全文在 router-core.mjs）；core 工具集；首次 tool call 放开 |
| `myDshPresets` | warmup 变体（合成暖场轮的另一实现） |
| `deepseek-harness` | DSH 本体（str_replace_editor schema 来源） |

## 5. 已知偏差与路线图（诚实部分，视频可选讲）

对齐核查结论：核心机制（工具面、提升条件、persona 文本、首轮轨迹）**精确对齐**；3 个实质偏差：

1. **Flash 未用完整 w7 persona**（缺"不要跑环境检查/回顾已完成步骤"反跑题锚）——活证据：Pro 会话首轮动作就是环境探测，正是 w7 明文禁止的行为
2. **persona 提升后不保持**（参考全程不变；pi 生态下修复应采用"追加"而非"替换"）
3. **提升后全量恢复工具**（参考用 resident 集渐进解锁防回潮；实测两个会话暂无回潮，观察中）

另：无合成暖场轮（zero 变体的 "This round is a test..." 双轮锚定）——刻意从简，单轮轨迹已实测复现。

以上 1–3 是 v0.1.1 候选改动。

## 6. 工程与发布信息

- 代码：`~/Agentspace/pi-deepseek-harness-anchor/`（extensions/deepseek-anchor/{index,policy,editor}.ts，测试 18 个全过，typecheck 干净）
- npm 包名 `pi-deepseek-anchor` 已被占（他人 2026-08-15 发布的 dsh 移植），故用现名
- 发布路径踩坑记录：npm 强制 2FA；Passkey 无法用于 CLI `--otp`；最终用恢复码在 CLI 绑 TOTP 后发布成功；GitHub Actions OIDC trusted publishing workflow 已就位（`.github/workflows/publish.yml`），但 npm 要求**首版必须传统发布**（文档 issue #1926），trusted publisher 尚需到包设置页配置
- git 身份：user Lertian <a33629237@outlook.com>；SSH key `~/.ssh/dsh_github_ed25519`

## 7. 视频叙事建议

1. **问题**：DeepSeek V4 在通用 agent（pi）里行为漂移——大段规划、迟疑、"let me"式开场，与官方 harness 里的表现判若两模型
2. **原理**：轨迹锚定——第一个请求的系统提示 + 工具面决定整场行为模式（5/5 vs 0/11 的复现数据是钩子）
3. **方案**：双通道（Pro/Flash）、Minimal 工具对、durable 提升、非目标模型零影响
4. **实测**：会话 A/B 对照（8,687 vs 1,511 字符首轮思维）、模型"我们只有 bash 和 editor"的自我认知、45 分钟自主黑洞渲染迭代、453 消息弹球机
5. **收尾**：一行安装命令；诚实讲 3 个已知偏差作为 roadmap

## 8. 注意事项

- 视频素材如引用会话文件，注意其中可能包含用户环境信息（路径 /Users/lertian 等），按需打码
- blackhole.html / marble-machine 是锚定会话的产出物，可作为"效果演示"录屏素材
- 本文件不会被 npm 打包（package.json `files` 仅含 `extensions/`），但会进 git 仓库——不想公开就别 commit
