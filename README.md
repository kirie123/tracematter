# TraceMatter

**Turn failed agent decisions into reviewed training data.**

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [CLI](#cli-workflow) · [Contributing](#contributing) · [MIT](LICENSE)

TraceMatter is a local CLI and review workbench for teams building tool-using agents. Pick a decision in a trace, inspect what the agent could see, and correct its next action. Export approved decisions as supervised fine-tuning (SFT) examples or preference pairs for DPO.

An expert can use later events to diagnose a mistake. The student gets the history available **at the decision point**. TraceMatter stores expert guidance and verification results separately so reviewers can check whether the correction follows from that history alone.

![TraceMatter review workbench showing the decision queue, tool observations, original action and expert correction](docs/images/expert-workbench.png)

## Quick start

Use **Node.js 24** and npm. The included example runs locally without a GPU, API key, or agent runtime. The workbench currently uses Simplified Chinese.

```sh
git clone https://github.com/kirie123/tracematter.git
cd tracematter
npm ci
node examples/pi-demo.mjs | node factory/cli.mjs import -
npm run dev
```

The demo runs the [Pi Agent](https://github.com/earendil-works/pi/tree/main/packages/agent) loop with scripted model replies and a real, read-only scheduling tool. To skip generation, use `node factory/cli.mjs import examples/decisions.jsonl` instead of the pipeline. On Windows, use PowerShell 7 or later for UTF-8 pipes.

Open [127.0.0.1:4317](http://127.0.0.1:4317). A fresh database shows **12 synthetic decisions**. After the first build, use `npm start` to reopen the workbench.

### Review your first decision

Select **移动端改版** (mobile redesign). The agent tried to publish a plan. Two tasks require 6 and 4 hours, but only 6 hours are available. Even a draft would miss the scheduling conflict. The agent should ask which work to defer.

Enter these values in the review panel. The evidence must be an exact excerpt from the visible history.

| Field | Example |
| --- | --- |
| 错误类型 · Error category | Capacity conflict |
| 可见依据 · Visible evidence | `{"hours":[6,4],"capacity":6,"authorized":false}` |
| 专家指导 · Expert guidance | Check total demand against capacity before deciding whether to publish. |
| 修正动作 · Corrected action | `{"action":"clarify","gap":4}` |

1. Click **保存修正** (save), then **运行验收** (verify). The bundled rule checks both the original and corrected actions.
2. Open **训练预览** (training preview). Check that the student sees the tool result and the correction. The expert guidance should be absent.
3. In **审核意见** (review note), explain why the action follows from the evidence, e.g. `6 + 4 − 6 = 4 hours short`. Confirm the checkbox and click **核准样本** (approve).
4. Click **导出数据集** (export), or run the commands below from a second terminal in the repository root.

```sh
node factory/cli.mjs export .tracematter/first-sft sft
node factory/cli.mjs export .tracematter/first-dpo dpo
```

With one approved training decision, each directory contains one row in `data.jsonl` and a matching provenance record in `manifest.jsonl`. Choose a new directory for each export.

Run `node factory/cli.mjs audit` before export to check training coverage and held-out overlap. The [live Pi and LoRA pilot](docs/LIVE_PILOT.md) (Chinese) documents a regression in first-step tool use after correction-only training.

## CLI workflow

The CLI uses only Node built-ins, including SQLite. You can skip the web dependencies for a CLI-only setup. The CLI and workbench share `.tracematter/main.db` by default. Set `TM_DB` or pass `--db PATH` to use a different database.

```sh
node factory/cli.mjs help
node factory/cli.mjs list
node factory/cli.mjs show 831da8fa38c3541d
node factory/cli.mjs events 831da8fa38c3541d
```

The ID above belongs to the bundled mobile redesign example. For batch processing, each write accepts a JSONL file or `-` for stdin.

| Stage | Commands | What happens |
| --- | --- | --- |
| Capture | `import`, `capture`, `harbor` | Store a decision with its visible history, available tools, and original action. |
| Correct | `edit`, `jobs`, `submit` | Write a correction directly or give a teacher the private guidance. Match replies by ID and revision. |
| Verify | `checks`, `verify`, `evidence` | Run the scheduling rule or attach an external verifier's result to the candidate digest. |
| Review | `preview`, `approve`, `return` | Check the student's input and explain the decision. Editing invalidates earlier verification and approval. |
| Release | `export` | Export approved training rows only. Keep development and test rows out of the release. |

### Connect an existing agent

Start with the [decision JSONL examples](examples/decisions.jsonl). Record the request the model actually received, including tool observations. Assign related task variants to the same `family` and split before importing.

- **Pi** — [Wrap the provider stream](factory/pi.mjs) or inspect the [agent loop example](examples/pi-demo.mjs).
- **Harbor** — The adapter reads a selected text turn from the `training_trace.turns` capture format. Other log formats need a converter.
- **Teachers and verifiers** — Use the JSONL interface with your own workers. See the [correction skill](skills/expert-correction/SKILL.md) and [CLI contracts](docs/CLI.md) (Chinese).

### What reaches the trainer?

Both formats include `prompt` and optional `tools`. SFT adds `completion` with the corrected assistant action. DPO adds `chosen` with the correction and `rejected` with the original action. Use the [template checker](examples/check_training.py) as an example of validating the token boundary for a specific model.

Each row covers **one decision**. If a correction changes a tool call, replay the branch in your harness before using later observations. TraceMatter does not execute that branch or train model weights.

## Data handling

Use the workbench on a trusted machine. It binds to loopback and has no user authentication. Redact secrets before import. The database, revision history, teacher jobs, and exports can contain sensitive text. An external verifier's digest ties its report to a candidate, but the operator must still trust the verifier.

## Contributing

Bug reports and pull requests are welcome. For a new adapter, include a minimal synthetic trace and the expected student prompt. For a verifier, include one passing and one failing example. Keep private traces and credentials out of issues and fixtures.

```sh
npm test
npm run build
npm run test:ui
```

The browser test requires local Google Chrome. See the [design notes](docs/EXPERT_FACTORY.md) and [pilot report](docs/PILOT.md) (Chinese). The original Tauri transcript viewer has a [separate guide](README.legacy.md).

## License

[MIT](LICENSE) © TraceMatter Contributors
