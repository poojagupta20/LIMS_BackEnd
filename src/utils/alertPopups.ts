import AsyncStorage from '@react-native-async-storage/async-storage';

// Remembers, per user, the newest alert already shown on this phone, so each alert pops up only once.
const key = (userId: string) => `@dc_lims_last_alert_v1:${userId}`;

export interface PopupContent {
  title: string;
  body: string;
}

/** Pure part: which unread alerts are newer than the last one shown, and what should pop up. */
export function buildPopups(list: any[], lastShown: string | null): { popups: PopupContent[]; newest: string | null } {
  const time = (value: string | null) => (value ? new Date(value).getTime() : 0);
  let newest = lastShown;
  for (const n of list) if (time(n.created_at) > time(newest)) newest = n.created_at;
  // First use on this phone: old alerts stay in the Alerts tab, they do not all pop up.
  if (lastShown === null) return { popups: [], newest: newest ?? new Date(0).toISOString() };

  const fresh = list
    .filter((n) => !n.is_read && time(n.created_at) > time(lastShown))
    .sort((a, b) => time(a.created_at) - time(b.created_at));
  if (fresh.length > 3) {
    return {
      popups: [{ title: `${fresh.length} new LIMS alerts`, body: 'Open the Alerts tab to see them.' }],
      newest,
    };
  }
  return { popups: fresh.map((n) => ({ title: n.title, body: n.message || '' })), newest };
}

export async function takeNewPopups(userId: string, list: any[]): Promise<PopupContent[]> {
  const lastShown = await AsyncStorage.getItem(key(userId));
  const { popups, newest } = buildPopups(list, lastShown);
  if (newest && newest !== lastShown) await AsyncStorage.setItem(key(userId), newest);
  return popups;
}
