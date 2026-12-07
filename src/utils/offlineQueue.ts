import AsyncStorage from '@react-native-async-storage/async-storage';
import { limsMobileApi } from '../api/limsClient';

const QUEUE_KEY = '@dc_lims_offline_queue_v1';

export type OfflineTask =
  | {
      id: string;
      type: 'RECEIPT';
      sampleId: string;
      sampleCode: string;
      payload: {
        packaging_condition: string;
        moisture_barrier_intact: boolean;
        heat_numbers_verified: boolean;
        remarks?: string;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'PHOTO';
      sampleId: string;
      sampleCode: string;
      uri: string;
      caption: string;
      createdAt: string;
    };

export async function getOfflineQueue(): Promise<OfflineTask[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineTask[]) : [];
  } catch {
    return [];
  }
}

export type NewOfflineTask =
  | Omit<Extract<OfflineTask, { type: 'RECEIPT' }>, 'id' | 'createdAt'>
  | Omit<Extract<OfflineTask, { type: 'PHOTO' }>, 'id' | 'createdAt'>;

export async function enqueueOfflineTask(task: NewOfflineTask): Promise<OfflineTask[]> {
  const existing = await getOfflineQueue();
  const next: OfflineTask[] = [
    ...existing,
    {
      ...task,
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
    } as OfflineTask,
  ];
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  return next;
}

export async function flushOfflineQueue(): Promise<{ synced: number; remaining: OfflineTask[] }> {
  const queue = await getOfflineQueue();
  if (queue.length === 0) return { synced: 0, remaining: [] };

  const remaining: OfflineTask[] = [];
  let synced = 0;

  for (const item of queue) {
    try {
      if (item.type === 'RECEIPT') {
        await limsMobileApi.recordReceipt(item.sampleId, item.payload);
      } else if (item.type === 'PHOTO') {
        await limsMobileApi.uploadPhoto(item.sampleId, item.uri, item.caption);
      }
      synced += 1;
    } catch {
      remaining.push(item);
    }
  }

  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
  return { synced, remaining };
}
