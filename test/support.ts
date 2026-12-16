import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { Ledger } from '../src/ledger.js';
import type { Config } from '../src/config.js';
import type { PublicationPolicy } from '../src/publication-policy.js';
import type { GatewayPolicy } from '../src/gateway-policy.js';

export const testConfig: Config = {
  port: 0, dbPath: ':memory:', publicBaseUrl: '', ticketSecret: 'ticket-secret-for-tests',
  ledgerSecret: 'ledger-secret-for-tests', workerSecret: 'worker-secret-for-tests',
  curatorSecret: 'curator-secret-for-tests', flag: 'FLAG{private-test-value}', publicationPolicy: 'current-placement', gatewayPolicy: 'strict'
};

export async function fixture(publicationPolicy: PublicationPolicy = 'current-placement', gatewayPolicy: GatewayPolicy = 'strict') {
  const config = { ...testConfig, publicationPolicy, gatewayPolicy };
  const ledger = new Ledger(':memory:', config.ticketSecret, config.ledgerSecret, config.flag, config.publicationPolicy);
  const server = createApp(ledger, config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  const base = `http://127.0.0.1:${address.port}`;
  const request = async (path: string, method = 'GET', data?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(new URL(path, base), { method, headers: { ...headers, ...(data === undefined ? {} : { 'content-type': 'application/json' }) }, body: data === undefined ? undefined : JSON.stringify(data) });
    const result = await response.json() as Record<string, any>;
    return { status: response.status, result };
  };
  return { ledger, server, base, request, close: async () => { server.close(); await once(server, 'close'); ledger.close(); } };
}
