# Pi Agent 真实调用与 SFT 验收记录

**当前定位为单机、有人审核的单步纠错工具。** 真实 API、模型训练和导出互通性已跑通。尚无证据证明仅凭这批样本可以交付可靠的排期 Agent。

## 哪些是真实执行

业务任务均为合成排期。通过已配置的 Anthropic 兼容服务访问模型，网关报告的模型标识为 claude-opus-5-5。Pi 执行只读 capacity 工具。覆盖缺口、恰好够且授权、富余但未授权、20 项和 48 项工时加总。5 个案例均实际调用一次工具，最终动作和缺口均与规则一致。初次试跑遇到推理块不兼容，修复后才统计这 5 条。另有 3 条脚本化错误由在线教师改写通过，未用于下方训练。

在本地 RTX 4090 让 Qwen3.5-2B 接收相同的系统、用户、首步工具调用和真实回包，只重新生成最后一步。贪心解码、关闭思考，按聊天模板结束标记停止，上限 192 token。4 次重复查询，1 次截断。截断样本被排除。对严格匹配的 capacity 调用将文本规范化为结构化工具消息并分配新 ID。

专家提示只提醒已有观察和避免重复调用。在线教师对 4 个错误分别返回 clarify/4、publish/0、draft/0、clarify/24。全部通过 capacity-v1，Codex 复核 4 条。draft 所在实例属于 dev。最终导出 3 条 SFT 和相同 3 条决策的 DPO 偏好对。开发集未参与更新。此处只有最后一步由学生生成，不代表学生完整自主完成了多轮任务。

## 真实训练与退化检查

两组各做一次固定种子 42、8 步 LoRA。Qwen3.5-2B BF16，q_proj 和 v_proj，rank 8、alpha 16，共 417792 个可训练参数，AdamW 学习率 0.00015。每步遍历全组，按目标 token 数加权，输入 mask 为 -100。保存并卸载后重新加载 adapter，首条样本前向损失与保存前一致。DPO 只检查聊天模板与数据对，未做偏好优化。

|配置|每步监督 token|生成正确首步调用|已有工具结果后动作与缺口全对|
|---|---:|---:|---:|
|基座|—|4/4|0/12|
|只学 3 条修正|33|0/4|2/12|
|修正加 3 条首步正例|75|4/4|2/12|

首步和末步分别测试，末步固定提供正确的前缀。4 个新项目各有缺口、授权充足、未授权充足三个变体。两组训练后在 12 道题上都只选 clarify，只有 2 道同时算对缺口。纠错组的训练损失虽从 0.80858 降至 0.33529，首步工具调用却退化。混合组增加了监督量，在看过第一组结果后设计，属于开发对照。正例由实验脚本从三个前缀提取，未经过纠错审批流程。不能据此确定通用混合比例、长期增益或端到端成功率。两份 adapter 均不建议部署。

## 本地复测

先 `npm ci`。联网测试独立于 npm test，调用会产生费用。通过环境提供 ANTHROPIC_MODEL、ANTHROPIC_AUTH_TOKEN 或 ANTHROPIC_API_KEY，可指定 HTTPS 的 ANTHROPIC_BASE_URL。仅用合成输入。设置 TM_MODEL 为本地 Qwen3.5-2B 目录。本次环境为 Node 24、PyTorch 2.7.0+cu118、Transformers 5.20.2、PEFT 0.21.2。用新目录，避免覆盖。

```sh
node tests/live-pi.mjs .tracematter/run smoke
node tests/live-pi.mjs .tracematter/run batch
node tests/live-pi.mjs .tracematter/run stress
python tests/replay_student.py .tracematter/run
node factory/cli.mjs --db .tracematter/run/run.db import .tracematter/run/student.jsonl
```

按 [CLI 手册](CLI.md) 为新库中实际错误填写可见证据和指导。用 jobs 导出到该目录 jobs.jsonl。以下 rewrite 会将作业中的规则、末次观察、原动作和指导发给配置的教师服务，每批最多 4 条。提交生成的 rewrite.jsonl，再单独验收与复核。用同一数据库运行 audit 并导出到该目录 sft 和 dpo。若模型行为变化，勿强行凑数。

```sh
node tests/live-pi.mjs .tracematter/run rewrite
node factory/cli.mjs --db .tracematter/run/run.db submit .tracematter/run/rewrite.jsonl
```

以下探针专用于同结构的 3 条合成 SFT、33 个目标 token，不自动用于其他数据集。

```sh
python tests/sft_probe.py .tracematter/run correction
python tests/sft_probe.py .tracematter/run mixed --with-first-actions
```

## 尚未通过的生产验收

- 数据有效性需要覆盖正确操作、工具调用、错误恢复、缺失信息和业务长尾，保留完整任务族盲测。现有评分器仅覆盖示例规则。真实任务需要在隔离环境中重放，验证最终状态和副作用。
- audit 会重新检查内置评分器、按规范化工具 ID 检查跨区重叠、报告动作缺口。警告不自动阻止导出，不能验证外部评分器，也不能识别所有语义泄漏。验收签字与角色目前由本地操作者声明。
- 多人生产前需要鉴权、脱敏与留存策略、独立审核、备份恢复、批量压力与故障测试。本轮没有验证这些条件。
