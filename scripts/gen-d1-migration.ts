import { writeFileSync } from 'node:fs';
import { SQLITE_SCHEMA, splitStatements } from '../src/db/schema.ts';
writeFileSync(new URL('../migrations/0001_init.sql', import.meta.url), `-- generated from src/db/schema.ts by scripts/gen-d1-migration.ts\n${splitStatements(SQLITE_SCHEMA).map((s) => `${s};`).join('\n\n')}\n`);
