const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || 'http://192.168.0.148:8000';
let csrfToken = '';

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

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errData = await res.json();
      message = errData.detail || errData.error || JSON.stringify(errData);
    } catch {
      // ignore non-JSON error
    }
    throw new Error(message);
  }

  if (res.status === 204) {
    return {} as T;
  }
  return (await res.json()) as T;
}

export const limsMobileApi = {
  async refreshCsrf(): Promise<void> {
    const data = await request<{ csrfToken?: string }>('/api/v1/auth/csrf/');
    if (data.csrfToken) csrfToken = data.csrfToken;
  },

  async login(email: string, password: string) {
    await this.refreshCsrf();
    const user = await request<any>('/api/v1/auth/login/', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (user.csrfToken) csrfToken = user.csrfToken;
    return user;
  },

  async logout() {
    await request('/api/v1/auth/logout/', { method: 'POST' });
    csrfToken = '';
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
    return request<any>(`/api/v1/samples/samples/${sampleId}/record-receipt/`, {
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

    return request<any>(`/api/v1/samples/samples/${sampleId}/upload-photo/`, {
      method: 'POST',
      body: formData,
    });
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
};
