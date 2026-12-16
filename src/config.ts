import type { PublicationPolicy } from './publication-policy.js';
import type { GatewayPolicy } from './gateway-policy.js';

export interface Config {
  port: number;
  dbPath: string;
  publicBaseUrl: string;
  ticketSecret: string;
  ledgerSecret: string;
  workerSecret: string;
  curatorSecret: string;
  flag: string;
  publicationPolicy: PublicationPolicy;
  gatewayPolicy: GatewayPolicy;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value || value.length < 16) throw new Error(`${name} must be set (at least 16 characters)`);
    return value;
  };
  const publicationPolicy = env.PUBLICATION_POLICY ?? 'current-placement';
  if (publicationPolicy !== 'current-placement' && publicationPolicy !== 'slot-witness') throw new Error('PUBLICATION_POLICY must be current-placement or slot-witness');
  const gatewayPolicy = env.GATEWAY_POLICY ?? 'strict';
  if (gatewayPolicy !== 'strict' && gatewayPolicy !== 'legacy-order') throw new Error('GATEWAY_POLICY must be strict or legacy-order');
  return {
    port: Number(env.PORT ?? 3000),
    dbPath: env.DB_PATH ?? './data/exhibit.sqlite',
    publicBaseUrl: env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:3000',
    ticketSecret: required('TICKET_SECRET'),
    ledgerSecret: required('LEDGER_SECRET'),
    workerSecret: required('WORKER_SECRET'),
    curatorSecret: required('CURATOR_SECRET'),
    flag: env.FLAG ?? 'FLAG{development-placeholder}',
    publicationPolicy,
    gatewayPolicy
  };
}
