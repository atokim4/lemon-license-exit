"""Gather candidate repos from Sourcegraph's public stream search API (no auth).
Usage: python3 -I gather_sg.py out.json"""
import json, sys, urllib.parse, urllib.request, time

QUERIES = {
  "licenses_url": 'api.lemonsqueezy.com/v1/licenses',
  "licenses_path": '/v1/licenses/activate',
  "licenses_validate": '/v1/licenses/validate',
  "sdk_activate": 'activateLicense( lang:typescript OR activateLicense( lang:javascript',
  "sdk_validate": 'validateLicense( @lemonsqueezy',
  "sdk_import": '@lemonsqueezy/lemonsqueezy.js',
  "lemonjs_overlay": 'app.lemonsqueezy.com/js/lemon.js',
  "webhook_xsig": 'X-Signature lemonsqueezy',
  "webhook_signing": 'LEMONSQUEEZY_WEBHOOK_SECRET',
  "py_license": 'lemonsqueezy.com/v1/licenses lang:python',
}

def run(q):
    full = f'context:global {q} count:all fork:no archived:no'
    url = 'https://sourcegraph.com/.api/search/stream?q=' + urllib.parse.quote(full)
    req = urllib.request.Request(url, headers={'Accept': 'text/event-stream', 'User-Agent': 'census-script'})
    hits = []
    with urllib.request.urlopen(req, timeout=180) as r:
        ev = None
        for raw in r:
            line = raw.decode('utf-8', 'replace').rstrip('\n')
            if line.startswith('event: '):
                ev = line[7:]
            elif line.startswith('data: ') and ev == 'matches':
                for m in json.loads(line[6:]):
                    if m.get('type') in ('content', 'path', 'symbol'):
                        hits.append({'repo': m['repository'], 'path': m.get('path'), 'commit': m.get('commit'),
                                     'stars': m.get('repoStars'), 'lines': [l.get('line','')[:200] for l in (m.get('lineMatches') or m.get('chunkMatches') or [])[:3] if isinstance(l, dict)]})
    return hits

import os
if os.environ.get('EXTRA'):
    QUERIES = {
  'kw_activate': 'patterntype:keyword lemonsqueezy licenses/activate',
  'kw_validate': 'patterntype:keyword lemonsqueezy licenses/validate',
  'kw_instance': 'patterntype:keyword lemonsqueezy instance_name license_key',
  'kw_sdk_validate': 'patterntype:keyword lemonsqueezy validateLicense',
  'kw_xsig': 'patterntype:keyword lemonsqueezy x-signature',
  'kw_lemon_squeezy_lic': 'patterntype:keyword "lemon squeezy" license_key activate',
    }
out = {}
for k, q in QUERIES.items():
    for attempt in range(2):
        try:
            out[k] = run(q); break
        except Exception as e:
            print(k, 'error', e, file=sys.stderr); time.sleep(5)
    print(k, len(out.get(k, [])), 'files', len({h['repo'] for h in out.get(k, [])}), 'repos', file=sys.stderr)
json.dump(out, open(sys.argv[1], 'w'), indent=1)
