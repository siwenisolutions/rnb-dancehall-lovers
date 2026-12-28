'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { find } = require('../public/js/docdates.js');

test('reads issue and expiry dates out of a document', () => {
  assert.deepEqual(find('Date of Issue: 3 March 2026  Expiry Date: 31/12/2026'), { expiry: '2026-12-31', issue: '2026-03-03' });
  assert.deepEqual(find('This licence is valid from 1st January 2026 to 31st December 2026.'), { expiry: '2026-12-31', issue: '2026-01-01' });
  assert.equal(find('Expires on January 5, 2027').expiry, '2027-01-05');
  assert.equal(find('VALID UNTIL 2027-02-28').expiry, '2027-02-28');
  assert.equal(find('Issued on 10 June 2026. This permit is valid for twelve (12) months.').expiry, '2027-06-10');
  assert.equal(find('Renewal due: 15.08.27').expiry, '2027-08-15');
});
test('does not guess when no expiry is written', () => {
  assert.deepEqual(find('Certificate of incorporation. Dated 4 May 2025.'), { expiry: '', issue: '2025-05-04' });
  assert.deepEqual(find('Call 0771 234 567, ref 12/2026/4431'), { expiry: '', issue: '' });
});
