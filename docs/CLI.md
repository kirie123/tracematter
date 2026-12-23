# 从一次纠错到一份训练文件

在项目根目录打开 PowerShell 7。Node 24 可直接跑 CLI，无需启动前端。默认写入 .tracematter/main.db。用 --db 指定单次路径，或设置 TM_DB；--actor 指定操作人。管道里直接调用 node，避免 npm 标题混入数据。所有 JSONL 均为 UTF-8。下面在**新终端**使用独立练习库。

## 五分钟跑一条

```powershell
npm ci
$env:TM_DB = ".tracematter/sandbox.db"
node factory/cli.mjs import examples/decisions.jsonl
node examples/guide.mjs | node factory/cli.mjs edit - --actor coach
node factory/cli.mjs jobs | Set-Content .tracematter/jobs.jsonl -Encoding utf8
node factory/cli.mjs show 831da8fa38c3541d
```

第一步导入 12 个决策。guide 脚本只为 pi-demo/ 开头的待指导任务生成演练标注。jobs 默认给出 8 个训练任务。下面模拟教师仅回复第一个任务。id 针对随仓库分发的样例，版本号仅适用于新库。

```powershell
'{"id":"831da8fa38c3541d","revision":2,"candidate":"{\"action\":\"clarify\",\"gap\":4}"}' | node factory/cli.mjs submit - --actor demo-teacher
'{"id":"831da8fa38c3541d","revision":3}' | node factory/cli.mjs verify -
node factory/cli.mjs preview 831da8fa38c3541d
```

检查学生输入能否独立推导答案。工具给出的总需求为 10，可用 6，缺口为 4，规则要求先澄清。确认后才核准。

```powershell
'{"id":"831da8fa38c3541d","revision":4,"realizable":true,"detail":"系统规则和工具观察足以推出缺口 4，须澄清"}' | node factory/cli.mjs approve - --actor demo-reviewer
node factory/cli.mjs export .tracematter/demo-sft sft
node factory/cli.mjs export .tracematter/demo-dpo dpo
node factory/cli.mjs events 831da8fa38c3541d
```

同一终端运行 npm run dev 可查看练习库。在未设置 TM_DB 的新终端运行 npm start 可回到主库。若端口被占用，构建后用 node factory/cli.mjs serve 4318。重练请换空库和新导出目录。

## 接入自己的数据

- **标准导入**。见 [完整样例](../examples/decisions.jsonl)。每行 source 唯一标识一次运行，turn 从 1 开始，task 是显示名，family 按业务实例族划分，split 取 train/dev/test。history 用 OpenAI 风格消息，含工具回包和调用 ID。tools 保留工具定义，function.arguments 为 JSON 对象的字符串。original 为当时的下一条 assistant。kind 默认 prevent，纠错前截断。recover 保留已发生的错误和真实观察。verifier 默认 external。
- **Pi**。参考 [完整接法](../examples/pi-demo.mjs)。在每个独立 run 创建一次 recordStream(realStreamFn, onDecision)，传到原 runAgentLoop。回调可直接 fromPi(record, meta) 后交 import，或将 {...record,meta} 写入受控文件交 capture。meta 含 source、task、family、split 等字段。仅对调用 result() 的完整响应采样，回调异常会传给调用方。先脱敏，采集时过滤助手的 thinking 块，保留可见文本和工具调用，多模态输入需自定义适配。原 harness 仍负责任务执行、工具权限和状态恢复。运行 `node examples/pi-demo.mjs | node factory/cli.mjs import -` 即可从 Pi 实时生成同一批示例。
- **Harbor**。执行 `node factory/cli.mjs harbor mini_capture.json 1 ledger train "账单汇总"`，适用于本地练习的 training_trace.turns 结构和 stop 文本回复。其他日志先转规范 JSONL。

## 操作协议

批命令接收文件路径或 -，每行分别提交。stdout 写成功结果，stderr 给行号、错误和汇总，部分失败返回非零，成功行保留。重复导入相同决策返回 duplicate。版本冲突先 show 复查。规则判错属于有效处理，检查 status 和 reason。

|命令|输入与用途|
|---|---|
|list [状态] / show ID [版本] / events [ID]|当前列表、完整快照、最近 300 个事件。状态为 guide、rewrite、verify、review、approved、returned|
|edit|id、revision、category、evidence、feedback。evidence 必须引用 history 正文原文。可附 candidate 直接送验，否则等待教师。再编辑会撤销先前证据和核准|
|jobs [分区]|待重写任务，含原始输入、错误动作和私有指导。默认 train，可指定 dev、test 或 all。访问过的测试题不能再充当盲测|
|submit|id、revision、candidate。只处理 rewrite，接受文本或完整 assistant 消息。批量教师按 ID 和版本回填，不按行号|
|checks [分区]|待验收的学生视图、评分器名与 digest。分区同 jobs|
|verify|id、revision。仅用于 capacity-v1，要求新动作正确且旧动作错误|
|evidence|外部验收器返回 id、revision、原样 digest、version、布尔 pass、detail。建议附证据路径、重放条件及新旧分数。摘要仅绑定样本内容，无法证明评分程序真实执行|
|approve / return|id、revision、detail，核准另需 realizable 为 true。没有足够可见依据、原动作同样可行，均应退回|
|preview ID sft 或 dpo|预览可能尚未验收的候选，供人工检查|
|export 新目录 sft 或 dpo|仅核准的 train，完全相同数据去重。data.jsonl 为 prompt + 可选 tools + completion 或 chosen/rejected，manifest.jsonl 按行对应来源和摘要。正式发布优先用 CLI 同次生成两份文件|

## 可选的本地教师

在上述练习的 jobs 文件生成后，**替代**手工 submit。仅用于合成排期任务。在 Python 环境中准备 CUDA 版 PyTorch、支持 Qwen3.5 的 Transformers 与 Accelerate。设置 TM_MODEL 指向已下载的 Qwen3.5-2B 目录，脚本仅加载本地文件。

```powershell
python examples/teacher.py .tracematter/jobs.jsonl .tracematter/candidates.jsonl
node factory/cli.mjs submit .tracematter/candidates.jsonl --actor Qwen3.5-2B
node factory/cli.mjs checks | Set-Content .tracematter/checks.jsonl -Encoding utf8
node factory/cli.mjs verify .tracematter/checks.jsonl --actor capacity-v1
node factory/cli.mjs list review
```

混合业务先按 verifier 分流，external 交给可信的外部验收器。只在隔离环境重放。Curator 或其他教师可读取 jobs，生成同格式 candidates 文件。教师不应取得数据库写权限。Skill 见 [操作说明](../skills/expert-correction/SKILL.md)。

对上面手动演练导出的数据做模板检查，SFT 可加 --loss 做冻结前向。

```powershell
python examples/check_training.py .tracematter/demo-sft --loss
python examples/check_training.py .tracematter/demo-dpo
```

## 使用边界

历史、候选和版本快照为明文。不要向训练器提供 jobs、数据库或审计文件。前端一次加载全队列概览，批量导入与导出优先 CLI。分区检查依据任务族与规范化输入摘要，改写文本或变换工具 ID 可能绕过精确去重。指导原句检查无法识别所有语义泄漏，必须复核可实现性。工具参数业务约束与完整环境效果由外部评分器负责。

## 发布前检查

`node factory/cli.mjs audit` 检查当前库的 SFT 发布视图。没有可发布数据、重新验收失败、去掉随机工具调用 ID 差异后出现跨区输入重叠时返回非零。warnings 报告重复输入、缺少工具调用监督、仅覆盖工具返回后的决策和内置排期动作覆盖缺口。此命令独立运行，导出不会自动拦截警告。参见 [真实 API 和 LoRA 试验](LIVE_PILOT.md)。
