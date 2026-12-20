"""Fetch each candidate's source at the pinned sha from codeload (streamed tar.gz),
keeping only small text/code files. Over the byte cap -> fall back to raw matched files.
Usage: python3 -I fetch.py candidates.json DEST_DIR"""
import json, sys, os, tarfile, urllib.request, concurrent.futures as cf

KEEP = ('.js','.mjs','.cjs','.ts','.tsx','.jsx','.vue','.svelte','.py','.php','.rb','.go','.rs','.cs','.java','.kt',
        '.swift','.dart','.json','.toml','.yml','.yaml','.md','.html','.astro','.cpp','.h','.hpp','.c','.lua','.ex')
SKIP_DIRS = ('node_modules/','/dist/','/build/','/vendor/','.min.js','/.git/')
CAP = 250 * 1024 * 1024
UA = {'User-Agent': 'census-script'}

class Capped:
    def __init__(s, f): s.f, s.n = f, 0
    def read(s, k=-1):
        b = s.f.read(k); s.n += len(b)
        if s.n > CAP: raise IOError('cap')
        return b

def raw(c, dest):
    owner_repo = c['repo'].split('github.com/')[1]
    files = list(c['paths']) + ['package.json', 'README.md', 'composer.json', 'manifest.json']
    for p in files:
        try:
            data = urllib.request.urlopen(urllib.request.Request(
                f'https://raw.githubusercontent.com/{owner_repo}/{c["commit"]}/{p}', headers=UA), timeout=60).read()
        except Exception:
            continue
        out = os.path.join(dest, p); os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, 'wb').write(data)

def one(c, root):
    owner_repo = c['repo'].split('github.com/')[1]
    dest = os.path.join(root, owner_repo.replace('/', '__'))
    if os.path.exists(dest + '.done'): return c['repo'], open(dest + '.done').read()
    os.makedirs(dest, exist_ok=True)
    url = f'https://codeload.github.com/{owner_repo}/tar.gz/{c["commit"]}'
    mode = 'tarball'
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
            with tarfile.open(fileobj=Capped(r), mode='r|gz') as t:
                for m in t:
                    if not m.isfile() or m.size > 1_000_000: continue
                    name = m.name.split('/', 1)[-1]
                    if not name.endswith(KEEP) or any(s in '/' + name for s in SKIP_DIRS): continue
                    out = os.path.join(dest, name)
                    if '..' in name: continue
                    os.makedirs(os.path.dirname(out), exist_ok=True)
                    open(out, 'wb').write(t.extractfile(m).read())
    except Exception as e:
        mode = f'raw ({type(e).__name__}: {str(e)[:60]})'
        raw(c, dest)
    open(dest + '.done', 'w').write(mode)
    return c['repo'], mode

cands = json.load(open(sys.argv[1]))
with cf.ThreadPoolExecutor(6) as ex:
    for repo, mode in ex.map(lambda c: one(c, sys.argv[2]), cands):
        print(repo, mode, flush=True)
