import axios from 'axios';

const configuredApiUrl =
  import.meta.env.VITE_API_URL || 'http://localhost:5000';

const normalizedApiUrl = configuredApiUrl.replace(/\/+$/, '');

export const API_BASE = normalizedApiUrl.endsWith('/api')
  ? normalizedApiUrl
  : `${normalizedApiUrl}/api`;

export const WS_BASE = (
    import.meta.env.VITE_WS_URL
        ? import.meta.env.VITE_WS_URL.replace(/\/+$/, '')
        : API_BASE.replace(/\/api$/, '').replace(/^http/, 'ws')
);

export const getWsUrl = (userId) => {
    if (userId === undefined || userId === null || userId === '') {
        return WS_BASE;
    }
    return `${WS_BASE}?userId=${encodeURIComponent(userId)}`;
};

const api = axios.create({
    baseURL: API_BASE,
    timeout: 15000,
});

// Attach JWT token to every request
api.interceptors.request.use((config) => {
    const token = localStorage.getItem('qnirvana_token');
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
});

// Handle 401 globally
api.interceptors.response.use(
    (res) => res,
    (err) => {
        const isAuthPage = window.location.pathname === '/login' || window.location.pathname === '/register';
        if (err.response?.status === 401 && !isAuthPage) {
            localStorage.removeItem('qnirvana_token');
            localStorage.removeItem('qnirvana_user');
            window.location.href = '/login';
        }
        return Promise.reject(err);
    }
);

export default api;
