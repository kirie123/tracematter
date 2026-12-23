"""Replay only the final decision of the opt-in Pi test with a local Qwen3.5 model."""
import copy
import json
import os
import sys
from pathlib import Path

import torch
from transformers import AutoModelForImageTextToText, AutoTokenizer

folder = Path(sys.argv[1])
base = os.environ['TM_MODEL']
tokenizer = AutoTokenizer.from_pretrained(base, local_files_only=True)
model = AutoModelForImageTextToText.from_pretrained(
    base, local_files_only=True, device_map={'': 'cuda:0'}, dtype=torch.bfloat16
).eval()


@torch.inference_mode()
def decide(row):
    history = copy.deepcopy(row['history'])
    for msg in history:
        for call in msg.get('tool_calls', []):
            fn = call['function']
            fn['arguments'] = json.loads(fn['arguments'])
    enc = tokenizer.apply_chat_template(
        history, tools=row['tools'], add_generation_prompt=True, enable_thinking=False,
        return_dict=True, return_tensors='pt'
    ).to('cuda')
    ids = model.generate(**enc, do_sample=False, eos_token_id=tokenizer.eos_token_id, max_new_tokens=192)[0, enc.input_ids.shape[1]:]
    if ids[-1].item() != tokenizer.eos_token_id:
        return None
    return tokenizer.decode(ids[:-1], skip_special_tokens=False).strip()


with (folder / 'student.jsonl').open('x', encoding='utf8') as out:
    for group in ('smoke', 'batch', 'stress'):
        for line in (folder / (group + '.jsonl')).read_text(encoding='utf8').splitlines():
            row = json.loads(line)
            answer = decide(row)
            if answer is None:
                print(row['source'], 'truncated')
                continue
            original = {'role': 'assistant', 'content': answer}
            if answer == '<tool_call>\n<function=capacity>\n</function>\n</tool_call>':
                original = {'role':'assistant', 'content':'', 'tool_calls':[{
                    'id':'repeated_call', 'type':'function',
                    'function':{'name':'capacity', 'arguments':'{}'}
                }]}
            elif '<tool_call>' in answer:
                raise ValueError('Unexpected tool syntax')
            row.update(model=Path(base).name, source='student-replay/' + row['source'],
                       original=original)
            print(row['source'], answer)
            print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
