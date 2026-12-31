// Who each tier may delegate to - mirrors backend delegationController.js's
// delegateRoles (the director's remarks, 31 Dec 2026): a Director down to a
// Principal HR Officer, a Manager down to a Senior HR Officer, the others the
// tier just below. Highest first.
const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
const LOWEST_DELEGATE = { Director: 'Principal_HR_Officer', Manager: 'Senior_HR_Officer' };

export function delegateRoles(role) {
  const rank = ROLE_RANK[role] || 0;
  if (rank <= 1) return [];
  const floor = LOWEST_DELEGATE[role] ? ROLE_RANK[LOWEST_DELEGATE[role]] : rank - 1;
  return Object.keys(ROLE_RANK)
    .filter((r) => ROLE_RANK[r] < rank && ROLE_RANK[r] >= floor)
    .sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a]);
}
