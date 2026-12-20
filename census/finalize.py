"""Apply hand-verified overrides (each with a reason) on top of the frozen classifier output.
Usage: python3 -I finalize.py census-labels.json population.json final.json"""
import json, sys
from collections import Counter
OVERRIDES = {
 'github.com/elie222/inbox-zero': ('server_license', 'license activation runs in the hosted Next.js web app (apps/web/utils/actions/premium.ts)'),
 'github.com/JimmyLv/BibiGPT-v1': ('server_license', 'lib/lemon.ts is called from Next.js proxy.ts / server code'),
 'github.com/hexabot-ai/Hexabot': ('shipped_client', 'self-hosted platform; packages/api hard-codes LEMON_SQUEEZY_API_BASE_URL'),
 'github.com/koel/koel': ('server_license', 'self-hosted, but calls the vendor proxy https://licenses.koel.dev/v1/, not LS directly'),
 'github.com/mthli/lemonsqueepy': ('tooling_or_docs', 'README: account/payment system template for web apps'),
 'github.com/UniAlternative/activation-script': ('excluded', 'not a seller; scripts that tamper with other apps\' license checks'),
}
NOTES = {'github.com/nuttyartist/notes': 'base URL comes from remote payment-details JSON; api.lemonsqueezy.com is only the fallback'}
auto = json.load(open(sys.argv[1])); pop = {c['repo']: c for c in json.load(open(sys.argv[2]))}
out = []
for r in auto:
    lab, why = OVERRIDES.get(r['repo'], (r['label'], ''))
    out.append({**r, 'auto_label': r['label'], 'label': lab, 'override': why, 'note': NOTES.get(r['repo'], ''),
                'stars_at_search': pop[r['repo']].get('stars')})
json.dump(out, open(sys.argv[3], 'w'), indent=1)
print(Counter(x['label'] for x in out))
sc = [x for x in out if x['label'] == 'shipped_client']
print('shipped', len(sc), 'host', sum(x['hardcodes_host'] for x in sc), 'sdk', sum(x['uses_sdk'] for x in sc),
      'remote-config', sum(bool(x['note']) for x in sc))
