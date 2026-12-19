/** Copy license keys + activations from Lemon Squeezy into this server's database.
 *  LEMONSQUEEZY_API_KEY=... [LEMONSQUEEZY_STORE_ID=...] [DATABASE_URL=... | LICENSE_DB_FILE=...] npm run import */
import { importFromLemonSqueezy } from '../src/importer/ls-import.ts';
import { openNodeRepo } from '../src/node-repo.ts';

const apiKey = process.env.LEMONSQUEEZY_API_KEY;
if (!apiKey) {
  console.error('Set LEMONSQUEEZY_API_KEY (Settings -> API in the Lemon Squeezy dashboard).');
  process.exit(2);
}
const repo = await openNodeRepo(process.env);
const report = await importFromLemonSqueezy(repo, {
  apiKey,
  storeId: process.env.LEMONSQUEEZY_STORE_ID ? Number(process.env.LEMONSQUEEZY_STORE_ID) : undefined,
  onProgress: (m) => console.error(m),
});
console.log(JSON.stringify(report, null, 2));
process.exit(0);
