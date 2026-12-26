const RAW_API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
export const API_BASE_URL = RAW_API_URL.replace(/\/+$/, '');

export const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'REQUEST_ERROR';
  }
}

export const getStoredToken = () => {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

export const setStoredToken = (token) => {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
};

export const apiRequest = async (path, { method = 'GET', body, token } = {}) => {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const authToken = token ?? getStoredToken();
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      data?.message || `Request failed with status ${response.status}`,
      response.status,
      data?.code
    );
  }

  return data;
};

export const authApi = {
  signup: (payload) => apiRequest('/api/auth/signup', { method: 'POST', body: payload }),
  login: (payload) => apiRequest('/api/auth/login', { method: 'POST', body: payload }),
  me: (token) => apiRequest('/api/auth/me', { token }),
};

export const matchApi = {
  list: () => apiRequest('/api/matches'),
  ballsSince: (matchId, since = 0, limit = 200) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}&limit=${limit}`),
  leaderboard: (matchId) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),
  myPredictions: (matchId) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`),
  submitPrediction: (matchId, payload) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      method: 'POST',
      body: payload,
    }),
  chatHistory: (matchId, limit = 50) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat?limit=${limit}`),
  sendChat: (matchId, text) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
      method: 'POST',
      body: { text },
    }),
  askMatch: (matchId, question) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: { question },
    }),
  inningsSummary: (matchId, innings) =>
    apiRequest(`/api/matches/${encodeURIComponent(matchId)}/innings/${innings}/summary`),
};
