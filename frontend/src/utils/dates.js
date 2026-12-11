// How dates read on screen: day first, the month in words ("10 Dec 2026",
// "10 Dec 2026, 16:06"), whatever the browser's own language setting - a
// month-first "6/10/2027" is read the other way round in Uganda.
const DAY = { day: 'numeric', month: 'short', year: 'numeric' };

export function showDate(value) {
  return value ? new Date(value).toLocaleDateString('en-GB', DAY) : '';
}

export function showDateTime(value) {
  return value ? new Date(value).toLocaleString('en-GB', { ...DAY, hour: '2-digit', minute: '2-digit' }) : '';
}
