"""Classify census repos by how they use Lemon Squeezy (rules only, no network).
Usage: python3 -I classify.py population.json SRC_DIR out.json"""
import json, os, re, sys

CODE = ('.js','.mjs','.cjs','.ts','.tsx','.jsx','.vue','.svelte','.py','.php','.rb','.go','.rs','.cs','.java','.kt',
        '.swift','.dart','.html','.astro','.cpp','.h','.hpp','.c','.lua','.ex')
TEST = re.compile(r'(^|/)(tests?|__tests__|spec|e2e|fixtures?|mocks?|examples?|docs?)/|\.(test|spec)\.|_test\.go$|Test\.php$', re.I)
LS_ID = re.compile(r'lemonsqueezy|lemon_squeezy|lemon-squeezy|lmsqueezy|LEMON_SQUEEZY', re.I)
HOST = re.compile(r'api\.lemonsqueezy\.com')
LIC_PATH = re.compile(r'licenses/(activate|validate|deactivate)')
SDK_IMPORT = re.compile(r'''['"]@lemonsqueezy/lemonsqueezy\.js['"]''')
SDK_LIC_CALL = re.compile(r'\b(activateLicense|validateLicense|deactivateLicense)\s*\(')
SERVER_PATH = re.compile(r'(^|/)(app/api|pages/api|api|server|backend|functions|routes|routers|controllers|lambda|workers?|supabase/functions|app/Http|app/Services|internal)/', re.I)
CLIENT_PATH = re.compile(r'(^|/)(renderer|src-tauri|electron|extension|browser-extension|popup|background|content-scripts?|app/src/main/(java|kotlin)|android|ios|desktop|main)/', re.I)
TOOLING_NAME = re.compile(r'starter|boilerplate|template|saas-?kit|skills|sdk|docs|-js$|\.js$', re.I)
TOOLING_README = re.compile(r'\b(starter( kit)?|boilerplate|template|saas kit|client library|api wrapper)\b', re.I)
CONNECTOR_DIR = re.compile(r'(^|/)(pieces|connectors?|integrations?|nodes|catalog|providers?|plugins)/[^/]*/?.*lemon', re.I)
NATIVE_EXT = ('.kt', '.swift', '.cpp', '.h', '.hpp', '.dart', '.rs', '.cs')

def walk(root):
    for d, _, fs in os.walk(root):
        for f in fs:
            p = os.path.join(d, f)
            yield os.path.relpath(p, root), p

def read(p):
    try:
        with open(p, 'r', encoding='utf-8', errors='replace') as fh: return fh.read(400_000)
    except OSError: return ''

def classify(c, src):
    root = os.path.join(src, c['repo'].split('github.com/')[1].replace('/', '__'))
    names = set(); ls_files, lic_files, sdk, host = [], [], False, False
    client_marker = []; marker_dirs = []; readme = ''; pkg = ''
    for rel, p in walk(root):
        names.add(rel)
        low = rel.lower()
        if low in ('readme.md', 'readme'): readme = read(p)
        if low == 'package.json': pkg = read(p)
        base = os.path.basename(low)
        d0 = os.path.dirname(rel)
        def mark(kind, d=d0):
            client_marker.append(kind); marker_dirs.append(d)
        if base == 'manifest.json':
            t = read(p)
            if 'manifest_version' in t: mark('browser-extension')
            if 'minAppVersion' in t: mark('obsidian-plugin')
        if base in ('manifest.config.ts', 'wxt.config.ts', 'manifest.config.js'): mark('browser-extension')
        if base == 'tauri.conf.json': mark('tauri', os.path.dirname(d0))
        if base == 'package.json':
            t = read(p)
            if re.search(r'"electron"\s*:', t): mark('electron')
            if '@raycast/api' in t: mark('raycast')
            if re.search(r'"vscode"\s*:\s*"\^', t): mark('vscode')
            if '"plasmo"' in t: mark('browser-extension')
            if '@lemonsqueezy/lemonsqueezy.js' in t: sdk = True
        if not low.endswith(CODE) or TEST.search(rel) or '/node_modules/' in '/' + rel: continue
        t = read(p)
        if low.endswith('.php') and re.search(r'^\s*\*?\s*Plugin Name:', t, re.M): mark('wordpress-plugin')
        if not (LS_ID.search(t) or SDK_IMPORT.search(t)): continue
        ls_files.append(rel)
        if HOST.search(t): host = True
        if SDK_IMPORT.search(t): sdk = True
        lic = (LIC_PATH.search(t) and (LS_ID.search(t))) or (SDK_IMPORT.search(t) and SDK_LIC_CALL.search(t))
        if lic: lic_files.append(rel)
    selfhost = any(n.lower().startswith(('dockerfile', 'docker-compose', 'compose.y')) or n.lower().endswith('/dockerfile') for n in names) \
        and re.search(r'self[- ]?host|docker (run|compose)|docker-compose up', readme, re.I) is not None
    owner = c['repo'].split('/')[1].lower()
    name = c['repo'].split('/')[-1]
    intro = re.sub(r'<[^>]+>|!?\[[^\]]*\]\([^)]*\)|https?://\S+', ' ', readme)[:500]
    connector_only = bool(ls_files) and all(CONNECTOR_DIR.search(f) for f in ls_files)
    tooling = owner == 'lmsqueezy' or TOOLING_NAME.search(name) is not None or TOOLING_README.search(intro) is not None or connector_only
    ev = {'ls_files': len(ls_files), 'license_files': lic_files[:5], 'client_markers': sorted(set(client_marker)),
          'selfhost': selfhost, 'uses_sdk': sdk, 'hardcodes_host': host}
    if not ls_files: label = 'not_ls'
    elif tooling: label = 'tooling_or_docs'
    elif not lic_files: label = 'billing_only'
    else:
        def near_marker(f):
            return any(d == '' or f.startswith(d + '/') for d in marker_dirs)
        in_client = any(CLIENT_PATH.search(f) or f.lower().endswith(NATIVE_EXT) or (near_marker(f) and not SERVER_PATH.search(f))
                        for f in lic_files)
        label = 'shipped_client' if in_client or selfhost else 'server_license'
    return {'repo': c['repo'], 'commit': c['commit'], 'label': label, **ev}

if __name__ == '__main__':
    pop = json.load(open(sys.argv[1]))
    res = [classify(c, sys.argv[2]) for c in pop]
    json.dump(res, open(sys.argv[3], 'w'), indent=1)
    from collections import Counter
    print(Counter(r['label'] for r in res))
