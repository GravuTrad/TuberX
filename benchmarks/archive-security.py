import hashlib, pathlib, zipfile, stat, json
from collections import Counter
root=pathlib.Path('archives')
def inspect(v):
    dest=root/f'v{v}'
    dest.mkdir()
    with zipfile.ZipFile(root/f'v{v}.zip') as z:
        seen=set()
        for i in z.infolist():
            p=pathlib.PurePosixPath(i.filename)
            if p.is_absolute() or '..' in p.parts or '\\' in i.filename or stat.S_ISLNK(i.external_attr>>16):
                raise ValueError(f'Unsafe archive member: {i.filename}')
            if i.filename.casefold() in seen: raise ValueError(f'Duplicate member: {i.filename}')
            seen.add(i.filename.casefold())
        z.extractall(dest)
    out={}
    for p in dest.rglob('*'):
        if p.is_file():
            with p.open('rb') as f: digest=hashlib.file_digest(f,'sha256').hexdigest()
            out[p.relative_to(dest).as_posix()]={'sha256':digest,'size':p.stat().st_size}
    print(f'V{v}: {len(out)} files, {sum(x["size"] for x in out.values())} uncompressed bytes')
    pathlib.Path(f'evidence/v{v}-hashes.json').write_text(json.dumps(out,indent=2))
    return out
a,b=inspect(4),inspect(5)
common=a.keys()&b.keys()
changed=sorted(p for p in common if a[p]!=b[p])
print(f'IDENTICAL {len(common)-len(changed)} files')
for p in changed: print('CHANGED',p,a[p]['sha256'],b[p]['sha256'])
for p in sorted(a.keys()-b.keys()): print('ONLY_V4',p)
for p in sorted(b.keys()-a.keys()): print('ONLY_V5',p)
