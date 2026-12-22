import { createHash, randomBytes } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import { findCode, replaceCode } from '../infrastructure/table-qr.repository.js';
import type { VenueTable } from '../infrastructure/venue-client.js';

export interface TableQr {
  table_id: string;
  table_label: string;
  token: string;
  url: string;
}

export interface QrTable {
  table_id: string;
  table_label: string;
  zone_name: string;
}

export interface TableQrService {
  /** Creates a new code for the table; the one before stops working. The token is only in this answer. */
  rotate(tableId: string): Promise<TableQr | 'not_found'>;
  resolve(token: string): Promise<QrTable | 'not_found' | 'rotated'>;
}

export interface TableQrDeps {
  pool: DbPool;
  readTable: (tableId: string) => Promise<VenueTable | null>;
  publicSiteUrl: string;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

export function createTableQrService({ pool, readTable, publicSiteUrl }: TableQrDeps): TableQrService {
  async function activeTable(tableId: string): Promise<VenueTable | null> {
    const table = await readTable(tableId);
    return table?.is_active === true ? table : null;
  }

  return {
    async rotate(tableId) {
      const table = await activeTable(tableId);
      if (table === null) return 'not_found';
      const token = randomBytes(16).toString('hex');
      await replaceCode(pool, table.id, hashOf(token));
      return {
        table_id: table.id,
        table_label: table.label,
        token,
        url: `${publicSiteUrl}/carta#mesa=${token}`,
      };
    },

    async resolve(token) {
      const code = await findCode(pool, hashOf(token));
      if (code === null) return 'not_found';
      if (!code.active) return 'rotated';
      const table = await activeTable(code.tableId);
      if (table === null) return 'not_found';
      return { table_id: table.id, table_label: table.label, zone_name: table.zone_name };
    },
  };
}
