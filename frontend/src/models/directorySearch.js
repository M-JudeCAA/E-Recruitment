import staffClient from './staffApiClient';
import { isEntraConfigured, searchStaffDirectory } from './entraAuth';

// UCAA staff matching a name or email, for pickers (DirectoryPersonField):
// Graph in the browser with the HR user's own Microsoft session, else the
// API's directory connection (GET /api/directory/people). Rejects with
// `unavailable` set when neither can search, so the page can fall back to
// typing the details in. Used by Staff accounts and the committee's members.
export async function searchDirectory(q) {
  if (isEntraConfigured('staff')) {
    try { return await searchStaffDirectory(q); } catch { /* try the API */ }
  }
  try {
    return (await staffClient.get('/api/directory/people', { params: { q } })).data;
  } catch (err) {
    throw Object.assign(new Error(err.response?.data?.error || 'The UCAA directory could not be searched'),
      { unavailable: err.response?.data?.code === 'DIRECTORY_NOT_CONFIGURED' });
  }
}
