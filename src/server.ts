import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { configFromEnv } from './config.js';
import { Ledger } from './ledger.js';
import { createApp } from './app.js';

const config = configFromEnv();
mkdirSync(dirname(config.dbPath), { recursive: true });
const ledger = new Ledger(config.dbPath, config.ticketSecret, config.ledgerSecret, config.flag, config.publicationPolicy);
const server = createApp(ledger, config);
server.listen(config.port, '0.0.0.0', () => console.log(`Exhibit Window listening on ${config.port}`));

function close(): void {
  server.close(() => { ledger.close(); process.exit(0); });
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
