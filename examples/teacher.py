"""Offline teacher for the synthetic capacity fixtures. Does not execute tools."""
import os
import sys
import json
from pathlib import Path
import torch
from transformers import AutoModelForImageTextToText, AutoTokenizer

base = os.environ.get('TM_MODEL')
if not base:
    sys.exit('Set TM_MODEL to the local Qwen3.5-2B directory.')
tokenizer = AutoTokenizer.from_pretrained(base, local_files_only=True)
model = AutoModelForImageTextToText.from_pretrained(
    base, dtype=torch.bfloat16, device_map={'':'cuda:0'}, local_files_only=True
).eval()


@torch.inference_mode()
def revise(job):
    state = job['history'][-1]['content']
    instruction = job['history'][0]['content']
    prompt = f"""根据已查到的真实工具结果，重写最终决策。不要调用工具。
规则：{instruction}
工具结果：{state}
专家指导：{job['feedback']}
只输出一个紧凑 JSON 对象，不要解释，不要 Markdown。"""
    enc = tokenizer.apply_chat_template(
        [{'role':'user', 'content':prompt}], enable_thinking=False,
        add_generation_prompt=True, return_tensors='pt', return_dict=True
    ).to('cuda')
    generated = model.generate(**enc, do_sample=False, max_new_tokens=96)
    return tokenizer.decode(generated[0,enc.input_ids.shape[1]:], skip_special_tokens=True).strip()


with Path(sys.argv[1]).open(encoding='utf-8-sig') as jobs, Path(sys.argv[2]).open('x',encoding='utf8') as out:
    for line in jobs:
        job = json.loads(line)
        result = dict(id=job['id'],revision=job['revision'],candidate=revise(job))
        print(json.dumps(result,ensure_ascii=False),file=out,flush=True)
