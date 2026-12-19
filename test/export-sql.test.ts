import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { nodeSqlite } from '../src/db/node-sqlite.ts';
import { SqliteRepo } from '../src/db/sqlite-repo.ts';
import { exportSql } from '../scripts/export-sql.ts';
import { DOCS_KEY, docsLicense } from './helpers.ts';

it('export-sql round-trips licenses and activations into a fresh database (the D1 load path), twice safely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lle-export-'));
  try {
    const src = nodeSqlite(join(dir, 'src.db'));
    const a = new SqliteRepo(src);
    await a.migrate();
    await a.upsertImportedLicense(docsLicense({ customer_name: "O'Brien" }));
    await a.upsertImportedInstance({ identifier: 'f70a79fa-6054-433e-9c1b-6075344292e4', license_id: 1, name: 'laptop', created_at: '2025-01-01T00:00:00.000Z' });
    src.close();
    const sql = exportSql(join(dir, 'src.db'));

    const dst = nodeSqlite(':memory:');
    const b = new SqliteRepo(dst);
    await b.migrate();
    for (let i = 0; i < 2; i++) for (const line of sql.trim().split('\n')) await dst.prepare(line).run();
    const found = await b.findByKey(DOCS_KEY);
    expect(found?.usage).toBe(1);
    expect(found?.license.customer_name).toBe("O'Brien");
    expect(await b.findInstance(1, 'f70a79fa-6054-433e-9c1b-6075344292e4')).not.toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
