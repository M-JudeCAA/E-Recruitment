import { delegateRoles } from '../../src/utils/delegation';

// Mirrors backend tests/delegationController.test.js (31 Dec 2026).
test.each([
  ['Director', ['Manager', 'Principal_HR_Officer']],
  ['Manager', ['Principal_HR_Officer', 'Senior_HR_Officer']],
  ['Principal_HR_Officer', ['Senior_HR_Officer']],
  ['Senior_HR_Officer', ['HR_Officer']],
  ['HR_Officer', []],
  [undefined, []]
])('%s may delegate to %j', (role, expected) => {
  expect(delegateRoles(role)).toEqual(expected);
});
