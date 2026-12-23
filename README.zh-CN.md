# TraceMatter

**把 Agent 做错的一步，变成经过审核的训练样本。**

[English](README.md) · [快速开始](#快速开始) · [CLI 手册](docs/CLI.md) · [系统设计](docs/EXPERT_FACTORY.md) · [MIT](LICENSE)

TraceMatter 为训练工具调用型 Agent 的开发者提供本地命令行和审阅工作台。你可以选中轨迹里的一次决策，检查当时的输入和工具结果，修正下一步动作，再把验收通过的样本导出为监督微调数据（SFT）或偏好对（DPO）。

专家可以看完整段轨迹来诊断错误。学生训练时只能看到**做决定时已有的历史**。工作台将专家指导、验收结果和审核意见单独保存，方便你判断学生凭当时的信息能否做出同样的决定。

![审阅工作台中的决策队列、工具观察、错误动作与专家修正](docs/images/expert-workbench.png)

## 快速开始

准备 **Node.js 24** 和 npm。示例在本机运行，无需 GPU、API 密钥或额外的私有仓库。Windows 建议使用 PowerShell 7 及以上版本，保证管道传递 UTF-8 文本。

```sh
git clone https://github.com/kirie123/tracematter.git
cd tracematter
npm ci
node examples/pi-demo.mjs | node factory/cli.mjs import -
npm run dev
```

示例调用 [Pi Agent](https://github.com/earendil-works/pi/tree/main/packages/agent) 的执行循环，用脚本模拟模型回复，实际执行只读的排期工具。也可以跳过生成环节，把上面的管道命令换成 `node factory/cli.mjs import examples/decisions.jsonl`。

打开 [本地工作台](http://127.0.0.1:4317)。新库会显示 **12 条合成决策**。完成首次构建后，可以用 `npm start` 再次启动。

### 做出第一条训练样本

选择「移动端改版」。Agent 准备直接发布排期。两项工作分别需要 6 和 4 小时，可用工时只有 6 小时。即便改成草案，也没解决工时冲突。合理的下一步是请用户明确哪些工作可以延期。

在右侧填写下表。可见依据需要逐字引用历史消息中的内容。

| 字段 | 示例 |
| --- | --- |
| 错误类型 | 工时不足 |
| 可见依据 | `{"hours":[6,4],"capacity":6,"authorized":false}` |
| 专家指导 | 决定是否发布前，先比较总需求与可用工时。 |
| 修正动作 | `{"action":"clarify","gap":4}` |

1. 点击「保存修正」和「运行验收」。排期评分器会同时检查原动作和修正动作。
2. 打开「训练预览」，检查学生输入里是否保留了工具结果，确认没有混入专家指导。
3. 在「审核意见」中写明判断依据，例如「6 + 4 − 6 = 4，工时不足，需要澄清」。勾选确认框，点击「核准样本」。
4. 点击「导出数据集」，或在项目根目录另开终端执行以下命令。

```sh
node factory/cli.mjs export .tracematter/first-sft sft
node factory/cli.mjs export .tracematter/first-dpo dpo
```

如果只核准了这一条训练决策，每个目录将包含一行训练数据 `data.jsonl` 和一行对应的来源记录 `manifest.jsonl`。每次导出请使用新目录。

发布前运行 `node factory/cli.mjs audit` 检查训练覆盖与跨区重叠。[真实 Pi 和 LoRA 试验](docs/LIVE_PILOT.md) 记录了只训练纠错样本导致首步工具调用退化的案例。

## CLI 工作流

CLI 的导入、审核和导出只依赖 Node 内置模块。生成 Pi 轨迹和使用网页需要先运行 `npm ci`。两个入口默认共用 `.tracematter/main.db`，可通过环境变量 `TM_DB` 或参数 `--db PATH` 指定其他数据库。

```sh
node factory/cli.mjs help
node factory/cli.mjs list
node factory/cli.mjs show 831da8fa38c3541d
node factory/cli.mjs events 831da8fa38c3541d
```

以上 ID 对应 Pi 示例中的「移动端改版」。批处理命令可从 JSONL 文件读取，传入 `-` 则读取标准输入。

| 环节 | 命令 | 作用 |
| --- | --- | --- |
| 采集 | `import`、`capture`、`harbor` | 保存决策发生时的历史、可用工具和原动作 |
| 纠错 | `edit`、`jobs`、`submit` | 专家直接改写或交给教师模型，按 ID 和版本关联结果 |
| 验收 | `checks`、`verify`、`evidence` | 运行内置排期规则或绑定外部评分结果 |
| 审核 | `preview`、`approve`、`return` | 检查学生能否独立做出决策，再次编辑会撤销旧验收和核准 |
| 发布 | `export` | 只导出已核准的训练数据，排除开发集和测试集 |

### 接入现有 Agent

先查看 [JSONL 样例](examples/decisions.jsonl)。保留模型实际收到的请求和工具观察，同一任务的相关变体应分配到相同的 `family` 和分区。

- **Pi Agent** 使用 [采集适配器](factory/pi.mjs) 包装模型调用，接入方式见 [完整示例](examples/pi-demo.mjs)。
- **Harbor** 支持读取 `training_trace.turns` 格式中指定的一轮文本回复。其他日志格式需要先转换。
- **教师与验收器** 可以按 [CLI 协议](docs/CLI.md) 交换 JSONL，或参考 [纠错 Skill](skills/expert-correction/SKILL.md) 接入自己的工作流。

### 训练器收到什么

两种格式都含 `prompt` 和可选的 `tools`。SFT 将修正动作放在 `completion`。DPO 将修正动作放在 `chosen`，原动作放在 `rejected`。可参考 [聊天模板检查脚本](examples/check_training.py) 核对特定模型的监督范围。

每条数据只覆盖**一次决策**。如果改变了工具调用，需要先在原运行环境中重放新分支，才能使用后续观察。TraceMatter 不会自动重放环境或更新模型权重。

## 数据安全

工作台仅监听本机回环地址，没有用户鉴权。请在可信机器上使用，导入前移除敏感信息。数据库、历史快照、教师任务和导出文件都可能包含明文。摘要用于核对验收结果与候选是否匹配，外部评分器的可信度仍需独立确认。

## 参与贡献

欢迎提交 Issue 和 Pull Request。新增适配器时，请附最小合成轨迹和预期学生输入。新增验收器时，请各提供一条应通过和应失败的样例。请勿把真实私有轨迹或凭据放入公开问题和测试文件。

```sh
npm test
npm run build
npm run test:ui
```

浏览器测试需要本机安装 Google Chrome。更多背景见 [系统设计](docs/EXPERT_FACTORY.md) 和 [早期试产复盘](docs/PILOT.md)。原 Tauri 轨迹查看器保留[独立文档](README.legacy.md)。

## 许可证

[MIT](LICENSE) © TraceMatter Contributors
