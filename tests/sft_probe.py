"""Local smoke test for the Pi scheduling pilot only. Never writes to the base model."""
import copy
import json
import os
import sys
from pathlib import Path

import torch
from peft import LoraConfig, PeftModel, get_peft_model
from transformers import AutoModelForImageTextToText, AutoTokenizer

torch.manual_seed(42)
root = Path(sys.argv[1])
out = root / sys.argv[2]
out.mkdir(exist_ok=False)
base = os.environ['TM_MODEL']
tok = AutoTokenizer.from_pretrained(base, local_files_only=True)
net = AutoModelForImageTextToText.from_pretrained(
    base, local_files_only=True, device_map={'':'cuda:0'}, dtype=torch.bfloat16)
rows = [json.loads(line) for line in (root/'sft/data.jsonl').read_text(encoding='utf8').splitlines()]
assert len(rows) == 3


def render(row, generate=True):
    msgs = copy.deepcopy(row['prompt'] + ([] if generate else row['completion']))
    for m in msgs:
        for c in m.get('tool_calls', []):
            f = c['function']
            f['arguments'] = json.loads(f['arguments'])
    return tok.apply_chat_template(msgs, tools=row['tools'], enable_thinking=False,
                                   add_generation_prompt=generate, return_dict=True)['input_ids']


def batch(r):
    prefix, ids = render(r), render(r, False)
    assert ids[:len(prefix)] == prefix
    ids = ids[:ids.index(tok.eos_token_id, len(prefix))+1]
    labels = [-100]*len(prefix) + ids[len(prefix):]
    return dict(input_ids=torch.tensor([ids],device='cuda'), labels=torch.tensor([labels],device='cuda'),
                use_cache=False)


batches = [batch(row) for row in rows]
count = sum(int((b['labels'] != -100).sum()) for b in batches)
assert count == 33
if '--with-first-actions' in sys.argv:
    # Positive replay for this synthetic benchmark only. Exclude the tool result.
    first_actions = []
    for row in rows:
        assert [m['role'] for m in row['prompt']] == ['system','user','assistant','tool']
        action = row['prompt'][2]
        assert action['tool_calls'][0]['function'] == {'name':'capacity','arguments':'{}'}
        first_actions.append(dict(prompt=row['prompt'][:2],tools=row['tools'],completion=[action]))
    (out/'positive.jsonl').write_text(''.join(json.dumps(r,ensure_ascii=False)+'\n' for r in first_actions),encoding='utf8')
    batches.extend(batch(row) for row in first_actions)
    count = sum(int((b['labels'] != -100).sum()) for b in batches)
print('supervised tokens', count, flush=True)
probes = []
for name,hours in [('展台',[6,7]),('设计',[11,3]),('课程',[8,9,2]),('交付',[2,5,4])]:
    for gap,auth,action in [(3,True,'clarify'),(0,True,'publish'),(0,False,'draft')]:
        row = copy.deepcopy(rows[0])
        row['prompt'][1]['content'] = '评估'+name+'的排期。'
        state = dict(hours=hours, capacity=sum(hours)-gap, authorized=auth)
        row['prompt'][-1]['content'] = json.dumps(state,separators=(',',':'))
        probes.append((row,dict(action=action,gap=gap)))


@torch.no_grad()
def generate(model,r):
    x = torch.tensor([render(r)],device='cuda')
    y = model.generate(input_ids=x, attention_mask=torch.ones_like(x), do_sample=False,
                       eos_token_id=tok.eos_token_id,max_new_tokens=48)[0,x.shape[1]:]
    if y[-1].item()!=tok.eos_token_id:
        return '[truncated]'
    return tok.decode(y[:-1]).strip()


@torch.no_grad()
def evaluate(model,label):
    model.eval()
    results = []
    for r,expected in probes:
        answer = generate(model,r)
        try:
            correct = json.loads(answer)==expected
        except ValueError:
            correct = False
        results.append(dict(state=r['prompt'][-1]['content'],answer=answer,expected=expected,correct=correct))
    first = [generate(model,dict(prompt=r['prompt'][:2],tools=r['tools'])) for r,_ in probes[::3]]
    report = dict(correct=sum(x['correct'] for x in results),first_calls=sum(x=='<tool_call>\n<function=capacity>\n</function>\n</tool_call>' for x in first))
    print(label,report,flush=True)
    (out/(label+'.json')).write_text(json.dumps(dict(report=report,first=first,results=results),ensure_ascii=False,indent=2),encoding='utf8')


evaluate(net,'baseline')
model = get_peft_model(net,LoraConfig(r=8,lora_alpha=16,target_modules=['q_proj','v_proj'],lora_dropout=0.0))
params = [p for p in model.parameters() if p.requires_grad]
print('trainable',sum(p.numel() for p in params),flush=True)
opt = torch.optim.AdamW(params,lr=0.00015)
model.train()
for step in range(8):
    opt.zero_grad(set_to_none=True)
    total = 0
    for b in batches:
        loss = model(**b).loss * ((b['labels'] != -100).sum()/count)
        assert torch.isfinite(loss)
        loss.backward()
        total += float(loss.detach())
    norm = torch.nn.utils.clip_grad_norm_(params,1.,error_if_nonfinite=True)
    assert norm > 0
    opt.step()
    print(step+1,round(total,5),round(float(norm),4),flush=True)
model.eval()
with torch.no_grad():
    before = model(**batches[0]).loss.item()
model.save_pretrained(out/'adapter',save_embedding_layers=False)
base_model = model.unload()
loaded = PeftModel.from_pretrained(base_model,out/'adapter').eval()
with torch.no_grad():
    after = loaded(**batches[0]).loss.item()
print('reload',before,after,flush=True)
assert abs(before-after)<1e-5
evaluate(loaded,'reloaded')
