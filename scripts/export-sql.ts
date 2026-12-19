/** Dump licenses + instances from a local SQLite file as INSERT statements for
 *  `wrangler d1 execute <db> --remote --file=licenses.sql`. Usage: npm run export-sql -- ./licenses.db > licenses.sql */
import { DatabaseSync } from 'node:sqlite';

export function exportSql(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  const lit = (v: unknown) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' || typeof v === 'bigint' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  const out: string[] = [];
  for (const table of ['licenses', 'instances', 'stripe_subscriptions']) {
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]) {
      const cols = Object.keys(row);
      out.push(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => lit(row[c])).join(', ')});`);
    }
  }
  db.close();
  return out.join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: npm run export-sql -- ./licenses.db > licenses.sql');
    process.exit(2);
  }
  process.stdout.write(exportSql(file));
}
