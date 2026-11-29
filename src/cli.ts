import { loadConfig } from './config.ts';
import { createPool } from './db.ts';
import { migrate } from './migrate.ts';
import { seedMenu, ensureOwner } from './seed.ts';

const cmd = process.argv[2];
const cfg = loadConfig();
const db = createPool(cfg.databaseUrl);
try {
  if (cmd === 'migrate') {
    const r = await migrate(db);
    console.log(r.applied.length ? `Applied: ${r.applied.join(', ')}` : 'Already up to date', `(current ${r.current})`);
  } else if (cmd === 'seed') {
    await migrate(db);
    const r = await seedMenu(db);
    console.log(`Menu loaded (${r.items} items).`);
    const pin = process.env.OWNER_PIN;
    if (pin) {
      const made = await ensureOwner(db, process.env.OWNER_HANDLE ?? 'owner', process.env.OWNER_NAME ?? 'Owner', pin);
      console.log(made ? 'Owner account created.' : 'An owner already exists; OWNER_PIN ignored.');
    } else console.log('No OWNER_PIN set: no owner account created. Set OWNER_PIN (and optionally OWNER_HANDLE, OWNER_NAME) and run again.');
  } else {
    console.error('Usage: node src/cli.ts migrate | seed');
    process.exitCode = 2;
  }
} finally {
  await db.end();
}
