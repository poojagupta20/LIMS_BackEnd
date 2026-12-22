import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { isAuthExpiredError, isNetworkRequestError, limsMobileApi } from '../api/limsClient';

const QUEUE_KEY = '@dc_lims_offline_queue_v1';

// Photos taken offline are copied out of the camera's temporary cache (which Android may clear)
// into the app's own documents folder, and deleted from there once sent or discarded.
const PHOTO_DIR = FileSystem.documentDirectory ? `${FileSystem.documentDirectory}offline-photos/` : null;

async function keepPhotoSafe(uri: string): Promise<string> {
  if (!PHOTO_DIR || uri.startsWith(PHOTO_DIR)) return uri;
  try {
    await FileSystem.makeDirectoryAsync(PHOTO_DIR, { intermediates: true });
    const ext = (uri.split('?')[0].match(/\.[a-zA-Z0-9]{2,5}$/) || ['.jpg'])[0];
    const dest = `${PHOTO_DIR}${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
    await FileSystem.copyAsync({ from: uri, to: dest });
    return dest;
  } catch {
    return uri; // keep the original path if the copy fails; behaviour is then as before
  }
}

async function removeKeptPhoto(uri?: string): Promise<void> {
  if (!PHOTO_DIR || !uri || !uri.startsWith(PHOTO_DIR)) return;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    /* nothing to clean up */
  }
}

export async function clearOfflineQueue(): Promise<void> {
  const queue = await getOfflineQueue();
  await AsyncStorage.removeItem(QUEUE_KEY);
  for (const item of queue) {
    if (item.type === 'PHOTO') await removeKeptPhoto(item.uri);
  }
}

type TaskMeta = {
  id: string;
  createdAt: string;
  /**
   * true  -> queued because the phone had no connection; synced automatically
   *          as soon as the LIMS server is reachable again.
   * false/undefined -> only synced when the user taps Sync Now. Items created
   *          by older app versions, and items the server already rejected once,
   *          stay manual so they are never re-sent silently.
   */
  autoSync?: boolean;
};

export type OfflineTask =
  | (TaskMeta & {
      type: 'RECEIPT';
      sampleId: string;
      sampleCode: string;
      payload: {
        packaging_condition: string;
        moisture_barrier_intact: boolean;
        heat_numbers_verified: boolean;
        remarks?: string;
      };
    })
  | (TaskMeta & {
      type: 'PHOTO';
      sampleId: string;
      sampleCode: string;
      uri: string;
      caption: string;
    })
  | (TaskMeta & {
      // A QR/barcode scanned while offline: looked up once the server is reachable.
      type: 'SCAN';
      code: string;
      sampleCode: string;
    });

function fingerprint(task: OfflineTask | NewOfflineTask): string {
  if (task.type === 'RECEIPT') {
    return JSON.stringify([
      task.type,
      task.sampleId,
      task.payload.packaging_condition,
      task.payload.moisture_barrier_intact,
      task.payload.heat_numbers_verified,
      task.payload.remarks || '',
    ]);
  }
  if (task.type === 'PHOTO') {
    return JSON.stringify([task.type, task.sampleId, task.uri]);
  }
  return JSON.stringify([task.type, task.code.trim().toUpperCase()]);
}

export async function getOfflineQueue(): Promise<OfflineTask[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OfflineTask[];
    const unique = new Map<string, OfflineTask>();
    for (const task of parsed) {
      const key = fingerprint(task);
      if (!unique.has(key)) unique.set(key, task);
    }
    const normalized = Array.from(unique.values());
    if (normalized.length !== parsed.length) {
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(normalized));
    }
    return normalized;
  } catch {
    return [];
  }
}

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type NewOfflineTask = DistributiveOmit<OfflineTask, 'id' | 'createdAt' | 'autoSync'>;

export async function enqueueOfflineTask(task: NewOfflineTask): Promise<OfflineTask[]> {
  const existing = await getOfflineQueue();
  const key = fingerprint(task);
  if (existing.some((item) => fingerprint(item) === key)) return existing;

  const stored = task.type === 'PHOTO' ? { ...task, uri: await keepPhotoSafe(task.uri) } : task;
  const next: OfflineTask[] = [
    ...existing,
    {
      ...stored,
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
      autoSync: true,
    } as OfflineTask,
  ];
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  return next;
}

export type ResolvedScan = { code: string; result: any };

export async function flushOfflineQueue(options: { autoOnly?: boolean } = {}): Promise<{
  synced: number;
  remaining: OfflineTask[];
  failures: string[];
  resolvedScans: ResolvedScan[];
  authExpired: boolean;
  stopReason: string;
}> {
  const queue = await getOfflineQueue();
  const empty = { synced: 0, remaining: queue, failures: [], resolvedScans: [], authExpired: false, stopReason: '' };
  if (queue.length === 0) return empty;

  const remaining: OfflineTask[] = [];
  const failures: string[] = [];
  const resolvedScans: ResolvedScan[] = [];
  let synced = 0;
  let stop = false; // connection lost or session expired: keep the rest untouched
  let authExpired = false;
  let stopReason = '';

  for (const item of queue) {
    if (stop || (options.autoOnly && !item.autoSync)) {
      remaining.push(item);
      continue;
    }
    try {
      if (item.type === 'RECEIPT') {
        await limsMobileApi.recordReceipt(item.sampleId, item.payload);
      } else if (item.type === 'PHOTO') {
        await limsMobileApi.uploadPhoto(item.sampleId, item.uri, item.caption);
        await removeKeptPhoto(item.uri);
      } else if (item.type === 'SCAN') {
        const result = await limsMobileApi.mobileScan(item.code);
        resolvedScans.push({ code: item.code, result });
      }
      synced += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Sync failed.';
      if (isNetworkRequestError(error) || isAuthExpiredError(error)) {
        authExpired = authExpired || isAuthExpiredError(error);
        stopReason = item.type === 'PHOTO'
          ? `${item.sampleCode}: the photo could not be sent (${message}). If this keeps failing, the photo file may no longer be on the phone — discard it and take the photo again.`
          : `${item.sampleCode}: ${message}`;
        stop = true;
        remaining.push(item);
        continue;
      }
      if (item.type === 'SCAN') {
        // The server answered but no sample matches: nothing to retry.
        failures.push(`${item.code}: ${message}`);
        continue;
      }
      // The server rejected the action: keep it, but never auto-resend it.
      remaining.push({ ...item, autoSync: false });
      failures.push(`${item.sampleCode}: ${message}`);
    }
  }

  // Merge with anything queued while this sync was running.
  const latest = await getOfflineQueue();
  const processedIds = new Set(queue.map((t) => t.id));
  const merged = [...remaining, ...latest.filter((t) => !processedIds.has(t.id))];
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(merged));
  return { synced, remaining: merged, failures, resolvedScans, authExpired, stopReason };
}
