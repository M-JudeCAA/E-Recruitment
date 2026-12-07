import axios from 'axios';

// VITE_API_URL=same-origin: the browser reaches the API through the server
// that served the page (the `vite preview` proxy in vite.config.js), so one
// build works on every site port and over HTTPS - used by the office-network
// test deployment in deploy/lan/.
const configuredApiUrl = import.meta.env.VITE_API_URL;
export const API_URL = configuredApiUrl === 'same-origin'
  ? window.location.origin
  : (configuredApiUrl || 'http://localhost:4000');

export const OFFLINE_MESSAGE = 'Server offline. We can\'t reach the server right now - please check your connection and try again shortly.';
export const TIMEOUT_MESSAGE = 'The server is taking too long to respond. Please try again.';
export const SESSION_ENDED_EVENT = 'erecruit:session-ended';
export const SERVER_ERROR_MESSAGE = 'Something went wrong on our side. Please try again in a moment.';

const client = axios.create({ baseURL: API_URL });

client.interceptors.request.use((config) => {
  const candidateToken = localStorage.getItem('candidateToken');
  const staffToken = localStorage.getItem('staffToken');
  const token = config.asStaff ? staffToken : candidateToken;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Every view reads `err.response?.data?.error` for what to show the user.
// Normalizing here means none of them ever surfaces a raw axios message
// ("Network Error", "Request failed with status code 500") or anything a
// server-side failure might have carried (database host, query text, stack
// details), and a request that never got a response at all - the server or
// network is down - reads as "Server offline" instead of each screen's
// generic fallback text. 4xx responses are left untouched: those are
// deliberate, user-facing validation/business messages.
function overrideError(error, status, message) {
  error.response = { ...(error.response || {}), status, data: { error: message } };
  return Promise.reject(error);
}

// Shared with the committee page's client (models/panelClient.js).
export function handleResponseError(error) {
  // A request cancelled on purpose (e.g. an aborted effect) isn't a failure to report.
  if (axios.isCancel(error)) return Promise.reject(error);

  if (!error.response) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return overrideError(error, 504, TIMEOUT_MESSAGE);
    }
    return overrideError(error, 503, OFFLINE_MESSAGE);
  }

  const { status } = error.response;
  // A 401 on a request that carried a session means the session is over -
  // expired, or the staff account was deactivated (which the API applies
  // at once). AuthContext ends it and the route guards send the person to
  // sign in again. Sign-in calls themselves use 401 for wrong credentials,
  // so they are left to their own screens.
  if (status === 401 && error.config?.headers?.Authorization && !/\/auth\//.test(error.config.url || '')) {
    window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, {
      detail: { kind: error.config.asStaff ? 'staff' : 'candidate', message: error.response.data?.error }
    }));
  }
  // A gateway status from the proxy means the API is unreachable, but the
  // API itself also answers 502 with a code when a service it relies on
  // (Microsoft Graph) refused or failed - that message says what to do.
  if ((status === 502 || status === 503 || status === 504) && !error.response.data?.code) {
    return overrideError(error, status, OFFLINE_MESSAGE);
  }
  // 501 is deliberate too: a feature not set up on this server yet (e.g.
  // Microsoft sign-in with no Entra settings) - its message says which.
  if (status >= 500 && status !== 501 && status !== 502) {
    return overrideError(error, status, SERVER_ERROR_MESSAGE);
  }
  return Promise.reject(error);
}

client.interceptors.response.use((response) => response, handleResponseError);

export default client;
