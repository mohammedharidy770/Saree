import { openDB, type DBSchema } from 'idb';
import type { HistoryRecord } from '../types/media';

interface SareeHistorySchema extends DBSchema {
  history: {
    key: string;
    value: HistoryRecord;
  };
}

let dbPromise: ReturnType<typeof openDB<SareeHistorySchema>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<SareeHistorySchema>('saree-local-history', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('history')) {
          db.createObjectStore('history', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export async function saveHistoryRecord(record: HistoryRecord): Promise<void> {
  const db = await getDb();
  await db.put('history', record);
}

export async function loadHistoryRecords(): Promise<HistoryRecord[]> {
  const db = await getDb();
  const rows = await db.getAll('history');
  return rows.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

export async function removeHistoryRecord(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('history', id);
}

export async function clearHistoryRecords(): Promise<void> {
  const db = await getDb();
  await db.clear('history');
}
