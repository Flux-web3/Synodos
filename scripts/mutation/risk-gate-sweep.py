#!/usr/bin/env python3
# Build 4 G: risk-gate mutation sweep. Run from packages/domain: python3 ../../scripts/mutation/risk-gate-sweep.py
# Restores the source file after every mutant (never touches git).
# For each add('CODE', <cond>, ...) in riskService.ts, replace <cond> with `true` (one at a time), run the
# domain suite, report survived/killed. Restores the file after each mutant.
import re, subprocess, sys, shutil
p='src/risk/riskService.ts'
src=open(p).read()
# match add( ws 'CODE', ws <cond up to the next top-level comma>
pat=re.compile(r"add\(\s*'([A-Z_]+)',\s*")
results=[]
for m in pat.finditer(src):
    code=m.group(1); i=m.end(); depth=0; j=i
    while j < len(src):
        c=src[j]
        if c in '([{': depth+=1
        elif c in ')]}':
            if depth==0: break
            depth-=1
        elif c==',' and depth==0: break
        j+=1
    cond=src[i:j]
    if cond.strip() in ('true','false'): continue
    line=src[:m.start()].count('\n')+1
    mutated=src[:i]+'true'+src[j:]
    open(p,'w').write(mutated)
    r=subprocess.run(['npx','vitest','run'],capture_output=True,text=True)
    out=r.stdout+r.stderr
    t=re.search(r'Tests\s+(.*)',out)
    killed = 'failed' in (t.group(1) if t else 'failed?')
    results.append((line,code,'KILLED' if killed else 'SURVIVED',(t.group(1) if t else '?').strip()))
    open(p,'w').write(src)
for r in results: print(*r, sep=' | ')
