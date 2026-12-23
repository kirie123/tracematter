"""Validate TraceMatter SFT/DPO JSONL against actual Qwen3.5 chat rendering.
Optional --loss computes teacher-forced SFT loss on the frozen local model.
"""
import argparse
import os
import json
from pathlib import Path
from transformers import AutoTokenizer

parser = argparse.ArgumentParser()
parser.add_argument("release", type=Path)
parser.add_argument("--model", default=os.environ.get("TM_MODEL"), required=not os.environ.get("TM_MODEL"))
parser.add_argument("--loss", action="store_true")
args = parser.parse_args()
tok = AutoTokenizer.from_pretrained(args.model, local_files_only=True)
if args.loss:
    import torch
    from transformers import AutoModelForImageTextToText
    net = AutoModelForImageTextToText.from_pretrained(
        args.model, local_files_only=True, device_map={"":"cuda:0"}, dtype=torch.bfloat16).eval()


def render(messages, tools, generate):
    for msg in messages:
        for call in msg.get("tool_calls", []):
            fn = call["function"]
            if isinstance(fn["arguments"], str):
                fn["arguments"] = json.loads(fn["arguments"])
    return tok.apply_chat_template(messages, tools=tools, tokenize=True, return_dict=True,
                                   add_generation_prompt=generate, enable_thinking=False)["input_ids"]


total = 0
with (args.release/"data.jsonl").open(encoding="utf8") as dataset:
    for i, line in enumerate(dataset, 1):
        sample = json.loads(line)
        prompt = sample["prompt"]
        tools = sample.get("tools")
        prefix = render(prompt, tools, True)
        for field in (["completion"] if "completion" in sample else ["chosen","rejected"]):
            targets = sample[field]
            assert len(targets) == 1 and targets[0]["role"] == "assistant"
            ids = render(prompt + targets, tools, False)
            assert ids[:len(prefix)] == prefix, (i, "chat template changed prefix")
            end = ids.index(tok.eos_token_id, len(prefix))
            assert end > len(prefix)
            ids = ids[:end+1]
            labels = [-100]*len(prefix) + ids[len(prefix):]
            total += len(ids)-len(prefix)
            print(i, field, "context", len(prefix), "targets", len(ids)-len(prefix), end=" ")
            if args.loss and field=="completion":
                with torch.inference_mode():
                    loss = net(input_ids=torch.tensor([ids],device='cuda'),
                               labels=torch.tensor([labels],device='cuda'), use_cache=False).loss
                    assert torch.isfinite(loss)
                    print("loss", round(loss.item(),5), end="")
            print()
assert total > 0
print("total target tokens", total)
