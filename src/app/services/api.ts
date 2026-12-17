import { API_BASE_URL } from './apiBase';
import { PHOTO_TOO_LARGE } from './photoUpload';

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  message?: string;
  errors?: Array<string | { field?: string; path?: string; message?: string; msg?: string }>;
}

/**
 * Surface the useful message from an error body. Validation responses may
 * carry an `errors` array alongside a generic `message` ("Validation
 * failed") — the per-field messages are the ones worth showing.
 */
function apiErrorMessage(data: unknown, fallback: string): string {
  const body = (data ?? {}) as { message?: string | string[]; errors?: unknown };
  if (Array.isArray(body.errors)) {
    const details = body.errors
      .map((e) => (typeof e === 'string' ? e : (e as { message?: string; msg?: string })?.message || (e as { msg?: string })?.msg))
      .filter((m): m is string => !!m);
    if (details.length) return [...new Set(details)].join(' ');
  }
  // Mongoose validation comes back as message: string[] — join it, never
  // hand an array to Error() and show a comma-spliced wall.
  if (Array.isArray(body.message)) {
    const details = body.message.filter((m): m is string => typeof m === 'string' && !!m);
    if (details.length) return [...new Set(details)].join(' ');
  }
  return (typeof body.message === 'string' && body.message) || fallback;
}

/** A 413 with no JSON message is Vercel rejecting the body before Express
 *  (measured 2026-12-11) — say what happened, never "try again" with the
 *  same file. A JSON 413 from Express keeps its own message. */
function errorMessage(status: number, data: unknown, fallback: string): string {
  return apiErrorMessage(data, status === 413 ? PHOTO_TOO_LARGE : fallback);
}

/** Server error with its machine-readable code (e.g. email_already_registered). */
export class ApiError extends Error {
  code?: string; status?: number;
  constructor(message: string, code?: string, status?: number) { super(message); this.code = code; this.status = status; }
}

/** 402 subscription_required ANYWHERE (onboarding included) goes to the
 *  plan/payment step — never a generic "Something didn't load / Try again"
 *  dead end. This is the recovery path for an account created while flags
 *  were mismatched: refresh or log in and land on payment. */
export function redirectToPaymentIfRequired(status: number, code?: string): boolean {
  if (status !== 402 && code !== 'subscription_required') return false;
  if (typeof window !== 'undefined'
      && !['/resubscribe', '/register/payment', '/billing/success'].includes(window.location.pathname)) {
    window.location.assign('/resubscribe');
  }
  return true;
}

export const NETWORK_ERROR = "Can't reach Spark'd Sazon right now. Check your connection and try again.";

/** JSON body or null — a proxy/HTML error page must not surface as a parse error. */
async function readJson(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return null; }
}

/** fetch() itself rejecting (backend down, offline, DNS) reads as one plain message. */
async function fetchOrNetworkError(url: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(url, options);
  } catch {
    throw new Error(NETWORK_ERROR);
  }
}

class ApiClient {
  private baseURL: string;
  private accessToken: string | null = null;

  constructor(baseURL: string) {
    this.baseURL = baseURL;
    this.loadToken();
  }

  private loadToken() {
    this.accessToken = localStorage.getItem('accessToken');
  }

  setToken(token: string) {
    this.accessToken = token;
    localStorage.setItem('accessToken', token);
  }

  clearToken() {
    this.accessToken = null;
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ApiResponse<T>> {
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    if (this.accessToken) {
      headers['Authorization'] = `Bearer ${this.accessToken}`;
    }

    try {
      const response = await fetchOrNetworkError(`${this.baseURL}${endpoint}`, {
        ...options,
        headers,
      });

      const data = await readJson(response) as ApiResponse<T> | null;

      if (!response.ok) {
        // Handle 401 Unauthorized - try to refresh token
        if (response.status === 401 && this.accessToken) {
          const refreshed = await this.refreshToken();
          if (refreshed) {
            // Retry the original request
            return this.request<T>(endpoint, options);
          }
        }

        redirectToPaymentIfRequired(response.status, (data as { code?: string } | null)?.code);
        throw new ApiError(errorMessage(response.status, data, `Request failed (${response.status}). Please try again.`), (data as { code?: string } | null)?.code, response.status);
      }
      if (!data) throw new Error(NETWORK_ERROR);
      return data;
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error('Network error occurred');
    }
  }

  private async refreshToken(): Promise<boolean> {
    const refreshToken = localStorage.getItem('refreshToken');
    if (!refreshToken) {
      return false;
    }

    try {
      const response = await fetch(`${this.baseURL}/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refreshToken }),
      });

      if (!response.ok) {
        this.clearToken();
        return false;
      }

      const data = await response.json();
      this.setToken(data.data.accessToken);
      return true;
    } catch (error) {
      this.clearToken();
      return false;
    }
  }

  async get<T>(endpoint: string): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, { method: 'GET' });
  }

  async post<T>(endpoint: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  /** Upload a FormData payload (multipart/form-data).
   *  Do NOT set Content-Type — the browser must set it with the multipart boundary. */
  async postForm<T>(endpoint: string, form: FormData): Promise<ApiResponse<T>> {
    const headers: HeadersInit = {};
    if (this.accessToken) headers['Authorization'] = `Bearer ${this.accessToken}`;
    try {
      const response = await fetchOrNetworkError(`${this.baseURL}${endpoint}`, {
        method: 'POST',
        headers,
        body: form,
      });
      const data = await readJson(response) as ApiResponse<T> | null;
      if (!response.ok) {
        if (response.status === 401 && this.accessToken) {
          const refreshed = await this.refreshToken();
          if (refreshed) return this.postForm<T>(endpoint, form);
        }
        redirectToPaymentIfRequired(response.status, (data as { code?: string } | null)?.code);
        throw new ApiError(errorMessage(response.status, data, `Upload failed (${response.status}). Please try again.`), (data as { code?: string } | null)?.code, response.status);
      }
      if (!data) throw new Error(NETWORK_ERROR);
      return data;
    } catch (error) {
      if (error instanceof Error) throw error;
      throw new Error('Network error during upload');
    }
  }

  async put<T>(endpoint: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async patch<T>(endpoint: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async patchForm<T>(endpoint: string, form: FormData): Promise<ApiResponse<T>> {
    const headers: HeadersInit = {};
    if (this.accessToken) headers['Authorization'] = `Bearer ${this.accessToken}`;
    try {
      const response = await fetchOrNetworkError(`${this.baseURL}${endpoint}`, {
        method: 'PATCH',
        headers,
        body: form,
      });
      const data = await readJson(response) as ApiResponse<T> | null;
      if (!response.ok) {
        if (response.status === 401 && this.accessToken) {
          const refreshed = await this.refreshToken();
          if (refreshed) return this.patchForm<T>(endpoint, form);
        }
        redirectToPaymentIfRequired(response.status, (data as { code?: string } | null)?.code);
        throw new ApiError(errorMessage(response.status, data, `Upload failed (${response.status}). Please try again.`), (data as { code?: string } | null)?.code, response.status);
      }
      if (!data) throw new Error(NETWORK_ERROR);
      return data;
    } catch (error) {
      if (error instanceof Error) throw error;
      throw new Error('Network error during upload');
    }
  }

  /** Authenticated JSON request whose success body is binary (Diana's
   *  spoken question). Errors keep the normal JSON/code handling. */
  async postBlobResponse(endpoint: string, body: unknown): Promise<{ audio: Blob; headers: Headers }> {
    const headers: HeadersInit = { 'Content-Type': 'application/json' };
    if (this.accessToken) headers['Authorization'] = `Bearer ${this.accessToken}`;
    const response = await fetchOrNetworkError(`${this.baseURL}${endpoint}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 401 && this.accessToken) {
        const refreshed = await this.refreshToken();
        if (refreshed) return this.postBlobResponse(endpoint, body);
      }
      const data = await readJson(response) as ApiResponse<unknown> & { code?: string } | null;
      redirectToPaymentIfRequired(response.status, data?.code);
      throw new ApiError(
        errorMessage(response.status, data, `Request failed (${response.status}).`),
        data?.code, response.status,
      );
    }
    return { audio: await response.blob(), headers: response.headers };
  }

  async postBlob(endpoint: string, body: unknown): Promise<Blob> {
    return (await this.postBlobResponse(endpoint, body)).audio;
  }

  async delete<T>(endpoint: string): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}

export const apiClient = new ApiClient(API_BASE_URL);
