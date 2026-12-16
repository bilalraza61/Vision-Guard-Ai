import { API_CONFIG, buildApiUrl } from '@/config/api';
import { getAccessToken } from '@/lib/authToken';
import type { ApiResponse } from '@/types';
import { ApiError, classifyHttpError, classifyNetworkError, type ApiErrorKind } from '@/lib/apiError';

type ApiResult<T> = ApiResponse<T> & { errorKind?: ApiErrorKind; status?: number };

// Token storage abstraction - can be swapped for more secure storage
const tokenStorage = {
  getAccessToken: (): string | null => {
    return sessionStorage.getItem('access_token');
  },
  setAccessToken: (token: string): void => {
    sessionStorage.setItem('access_token', token);
  },
  getRefreshToken: (): string | null => {
    return localStorage.getItem('refresh_token');
  },
  setRefreshToken: (token: string): void => {
    localStorage.setItem('refresh_token', token);
  },
  clearTokens: (): void => {
    sessionStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
  },
};

// Request interceptor type
type RequestInterceptor = (config: RequestInit) => RequestInit;

// Response interceptor type
type ResponseInterceptor = (response: Response) => Response | Promise<Response>;

function toApiError(response: ApiResult<unknown>): ApiError {
  return new ApiError(
    response.error || 'The server returned an empty response.',
    response.errorKind ?? 'unknown',
    response.status,
  );
}

class ApiService {
  private requestInterceptors: RequestInterceptor[] = [];
  private responseInterceptors: ResponseInterceptor[] = [];

  // The Supabase access token is attached in request(); see getAccessToken().

  addRequestInterceptor(interceptor: RequestInterceptor): void {
    this.requestInterceptors.push(interceptor);
  }

  addResponseInterceptor(interceptor: ResponseInterceptor): void {
    this.responseInterceptors.push(interceptor);
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ApiResult<T>> {
    const url = buildApiUrl(endpoint);

    // Apply request interceptors
    let config: RequestInit = {
      ...options,
      cache: 'no-store', // Prevent aggressive browser caching of GET requests
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
    };

    // Authenticate with the signed-in user's Supabase session (auto-refreshed).
    const accessToken = await getAccessToken();
    if (accessToken) {
      const headers = new Headers(config.headers);
      headers.set('Authorization', `Bearer ${accessToken}`);
      config = { ...config, headers };
    }

    for (const interceptor of this.requestInterceptors) {
      config = interceptor(config);
    }

    // Create abort controller for timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.timeout);

    try {
      let response = await fetch(url, {
        ...config,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Apply response interceptors
      for (const interceptor of this.responseInterceptors) {
        response = await interceptor(response);
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        let errorMessage = errorData.message || `HTTP Error: ${response.status}`;
        
        if (Array.isArray(errorData.detail)) {
          errorMessage = errorData.detail.map((err: { loc: string | string[], msg: string }) => {
            const loc = Array.isArray(err.loc) ? err.loc.join('.') : err.loc;
            return `${loc}: ${err.msg}`;
          }).join(', ');
        } else if (typeof errorData.detail === 'string') {
          errorMessage = errorData.detail;
        }

        const classified = classifyHttpError(response.status, errorMessage);
        return {
          data: null as T,
          success: false,
          error: classified.message,
          errorKind: classified.kind,
          status: response.status,
        };
      }

      const data = await response.json();
      return {
        data,
        success: true,
      };
    } catch (error) {
      clearTimeout(timeoutId);
      // fetch() only rejects when no HTTP response arrived at all: the server is
      // down, unreachable, blocked by CORS, or the request timed out.
      const classified = classifyNetworkError(error);
      return {
        data: null as T,
        success: false,
        error: classified.message,
        errorKind: classified.kind,
      };
    }
  }

  async get<T>(endpoint: string, params?: Record<string, string>): Promise<ApiResult<T>> {
    const url = params
      ? `${endpoint}?${new URLSearchParams(params).toString()}`
      : endpoint;
    return this.request<T>(url, { method: 'GET' });
  }

  async getData<T>(endpoint: string, params?: Record<string, string>): Promise<T> {
    const response = await this.get<T>(endpoint, params);
    if (!response.success || response.data == null) {
      throw toApiError(response);
    }
    return response.data;
  }

  async post<T>(endpoint: string, data?: unknown): Promise<ApiResult<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  async postData<T>(endpoint: string, data?: unknown): Promise<T> {
    const response = await this.post<T>(endpoint, data);
    if (!response.success || response.data == null) {
      throw toApiError(response);
    }
    return response.data;
  }

  async put<T>(endpoint: string, data?: unknown): Promise<ApiResult<T>> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  async putData<T>(endpoint: string, data?: unknown): Promise<T> {
    const response = await this.put<T>(endpoint, data);
    if (!response.success || response.data == null) {
      throw toApiError(response);
    }
    return response.data;
  }

  async patch<T>(endpoint: string, data?: unknown): Promise<ApiResult<T>> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  async patchData<T>(endpoint: string, data?: unknown): Promise<T> {
    const response = await this.patch<T>(endpoint, data);
    if (!response.success || response.data == null) {
      throw toApiError(response);
    }
    return response.data;
  }

  async delete<T>(endpoint: string): Promise<ApiResult<T>> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }

  async deleteData<T>(endpoint: string): Promise<T> {
    const response = await this.delete<T>(endpoint);
    if (!response.success || response.data == null) {
      throw toApiError(response);
    }
    return response.data;
  }
}

// Export singleton instance
export const apiService = new ApiService();

// Export token storage for auth service
export { tokenStorage };
