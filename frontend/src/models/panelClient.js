import axios from 'axios';
import { API_URL, handleResponseError } from './apiClient';

// The shortlisting committee page's API client. A member signs in with their
// private link and a one-time code; the API then keeps them signed in with
// an HttpOnly cookie on their link's own path (backend
// committeeVerificationService.js), so these calls send cookies
// (withCredentials) and never a candidate's or staff member's token - a
// committee member is neither, and a 401 here must not end anyone's
// candidate or staff session.
const panelClient = axios.create({ baseURL: API_URL, withCredentials: true });

// The sign-in has run out (12 hours) or the link was replaced: the page
// listens for this and goes back to the code screen.
export const COMMITTEE_SIGN_IN_EVENT = 'erecruit:committee-sign-in';

panelClient.interceptors.response.use((response) => response, (error) => {
  if (error.response?.status === 401 && error.response.data?.code === 'VERIFICATION_REQUIRED') {
    window.dispatchEvent(new CustomEvent(COMMITTEE_SIGN_IN_EVENT, { detail: error.response.data }));
  }
  return handleResponseError(error);
});

export default panelClient;
