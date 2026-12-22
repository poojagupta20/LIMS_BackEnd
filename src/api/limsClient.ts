import AsyncStorage from '@react-native-async-storage/async-storage';

const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || 'http://192.168.0.148:8000';
let csrfToken = '';
let mobileAccessToken = '';

// Keeps the login across app restarts, like the web's session cookie.
// The server token itself expires after 8 hours (same as the web session).
const SESSION_KEY = '@dc_lims_mobile_session_v1';
const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

async function saveSession(user: any): Promise<void> {
  if (!mobileAccessToken) return;
  await AsyncStorage.setItem(
    SESSION_KEY,
    JSON.stringify({ token: mobileAccessToken, user, savedAt: Date.now(), apiBaseUrl: API_BASE_URL })
  );
}

export async function clearSavedSession(): Promise<void> {
  mobileAccessToken = '';
  csrfToken = '';
  await AsyncStorage.removeItem(SESSION_KEY);
}

export class LimsRequestError extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
    this.name = 'LimsRequestError';
  }
}

export function isNetworkRequestError(error: unknown): error is LimsRequestError {
  return error instanceof LimsRequestError && error.status === null;
}

// The backend answers an expired/invalid mobile bearer token with 401 or 403
// and the detail "Mobile session is invalid or expired.".
export function isAuthExpiredError(error: unknown): error is LimsRequestError {
  if (!(error instanceof LimsRequestError) || error.status === null) return false;
  if (error.status === 401) return true;
  if (error.status !== 403) return false;
  const msg = error.message.toLowerCase();
  return msg.includes('mobile session') || msg.includes('authentication credentials');
}

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (csrfToken && options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) {
    headers['X-CSRFToken'] = csrfToken;
  }
  if (mobileAccessToken) {
    headers.Authorization = `Bearer ${mobileAccessToken}`;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (err: any) {
    const detail = err?.message ? ` [${err.message}]` : '';
    throw new LimsRequestError(
      `Cannot reach the LIMS server at ${API_BASE_URL}. Check the server and network connection.${detail}`,
      null
    );
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errData = await res.json();
      message = errData.detail || errData.error || JSON.stringify(errData);
    } catch {
      // ignore non-JSON error
    }
    throw new LimsRequestError(message, res.status);
  }

  if (res.status === 204) {
    return {} as T;
  }
  return (await res.json()) as T;
}

/**
 * Multipart upload via React Native's XMLHttpRequest.
 * Expo replaces the global fetch with expo/fetch, which cannot send React Native
 * file parts ({ uri, name, type }) and fails with "Unsupported FormDataPart implementation".
 * XMLHttpRequest still uses React Native's native networking, which reads the file from `uri`.
 */
function uploadMultipart<T>(path: string, formData: FormData): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE_URL}${path}`);
    xhr.withCredentials = true;
    xhr.timeout = 120000;
    if (csrfToken) xhr.setRequestHeader('X-CSRFToken', csrfToken);
    if (mobileAccessToken) xhr.setRequestHeader('Authorization', `Bearer ${mobileAccessToken}`);
    xhr.setRequestHeader('Accept', 'application/json');

    const networkError = (reason: string) =>
      reject(
        new LimsRequestError(
          `Cannot reach the LIMS server at ${API_BASE_URL}. Check the server and network connection. [${reason}]`,
          null
        )
      );
    xhr.onerror = () => networkError('Upload failed');
    xhr.ontimeout = () => networkError('Upload timed out');
    xhr.onload = () => {
      let data: any = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
        return;
      }
      const message =
        data.detail || data.error || (Object.keys(data).length ? JSON.stringify(data) : `Request failed (${xhr.status})`);
      reject(new LimsRequestError(message, xhr.status));
    };
    xhr.send(formData);
  });
}

export const limsMobileApi = {
  /** True when the LIMS server is reachable (public health endpoint, no auth). */
  async isServerReachable(): Promise<boolean> {
    try {
      await request<any>('/api/v1/health/');
      return true;
    } catch {
      return false;
    }
  },

  hasMobileSession(): boolean {
    return mobileAccessToken !== '';
  },

  async refreshCsrf(): Promise<void> {
    const data = await request<{ csrfToken?: string }>('/api/v1/auth/csrf/');
    if (data.csrfToken) csrfToken = data.csrfToken;
  },

  async login(email: string, password: string) {
    await this.refreshCsrf();
    const user = await request<any>('/api/v1/auth/login/', {
      method: 'POST',
      headers: { 'X-LIMS-Client': 'mobile' },
      body: JSON.stringify({ email, password }),
    });
    if (user.csrfToken) csrfToken = user.csrfToken;
    if (user.mobile_access_token) mobileAccessToken = user.mobile_access_token;
    const { mobile_access_token: _token, csrfToken: _csrf, ...profile } = user;
    await saveSession(profile).catch(() => {});
    return user;
  },

  /** Restores a saved login (app reopened). Returns the user, or null if none/expired. */
  async restoreSession(): Promise<any | null> {
    try {
      const raw = await AsyncStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      const expired = !saved.savedAt || Date.now() - saved.savedAt > SESSION_MAX_AGE_MS;
      if (!saved.token || expired || saved.apiBaseUrl !== API_BASE_URL) {
        await clearSavedSession();
        return null;
      }
      mobileAccessToken = saved.token;
      return saved.user;
    } catch {
      return null;
    }
  },

  async logout() {
    try {
      await request('/api/v1/auth/mobile-logout/', { method: 'POST' });
    } finally {
      await clearSavedSession();
    }
  },

  async mobileScan(code: string) {
    return request<any>('/api/v1/samples/samples/mobile-scan/', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  async recordReceipt(
    sampleId: string,
    payload: {
      packaging_condition: string;
      moisture_barrier_intact: boolean;
      heat_numbers_verified: boolean;
      remarks?: string;
    }
  ) {
    return request<any>(`/api/v1/samples/samples/${sampleId}/receipt/`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async uploadPhoto(sampleId: string, uri: string, caption: string) {
    const formData = new FormData();
    formData.append('image', {
      uri,
      name: `sample_${Date.now()}.jpg`,
      type: 'image/jpeg',
    } as any);
    formData.append('caption', caption);

    return uploadMultipart<any>(`/api/v1/samples/samples/${sampleId}/photos/`, formData);
  },

  async getNotifications() {
    const data = await request<any>('/api/v1/communications/notifications/');
    return Array.isArray(data) ? data : data.results || [];
  },

  async markNotificationRead(id: string) {
    return request<any>(`/api/v1/communications/notifications/${id}/read/`, {
      method: 'POST',
    });
  },

  async registerPushToken(token: string, platform = 'android') {
    return request<any>('/api/v1/communications/push-tokens/', {
      method: 'POST',
      body: JSON.stringify({ token, platform }),
    });
  },

  async unregisterPushToken(token: string) {
    return request<any>('/api/v1/communications/push-tokens/unregister/', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },
};
