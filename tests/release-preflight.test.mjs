import assert from 'node:assert/strict';
import test from 'node:test';
import { validateReleaseConfiguration } from '../scripts/release-preflight.mjs';

test('local fixtures are explicitly allowed', () => {
  assert.deepEqual(validateReleaseConfiguration({ APP_ENV: 'local', PAYMENTS_MODE: 'fixture' }), []);
});
test('unknown environments are rejected', () => {
  assert.match(validateReleaseConfiguration({APP_ENV:'prod'})[0], /APP_ENV/);
});
test('production is blocked even with credentials', () => {
  const errors = validateReleaseConfiguration({APP_ENV:'production',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-live',RAZORPAY_KEY_ID:'rzp_live_example'});
  assert.ok(errors.some(x=>x.includes('LIVE PAYMENTS NOT CERTIFIED')));
});
const key = Buffer.alloc(32, 7).toString('base64'), mfa = 'ab'.repeat(32);
test('staging needs a secrets key for theatre payment credentials', () => {
  const errors = validateReleaseConfiguration({APP_ENV:'staging',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-test'});
  assert.ok(errors.some(x=>x.includes('CINEZO_SECRETS_KEY')));
  assert.ok(validateReleaseConfiguration({APP_ENV:'staging',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-test',CINEZO_SECRETS_KEY:'short'}).some(x=>x.includes('32 random bytes')));
});
test('a platform-wide Razorpay account is rejected: theatres connect their own', () => {
  const errors = validateReleaseConfiguration({APP_ENV:'staging',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-test',CINEZO_SECRETS_KEY:key,MFA_ENCRYPTION_KEY:mfa,RAZORPAY_KEY_ID:'rzp_test_example'});
  assert.ok(errors.some(x=>x.includes('no longer used')));
});
test('valid staging config passes', () => {
  assert.deepEqual(validateReleaseConfiguration({APP_ENV:'staging',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-test',CINEZO_SECRETS_KEY:key,MFA_ENCRYPTION_KEY:mfa}), []);
});
test('staging needs an MFA key for authenticator enrolment', () => {
  const errors = validateReleaseConfiguration({APP_ENV:'staging',DATABASE_URL:'postgres://example',PAYMENTS_MODE:'razorpay-test',CINEZO_SECRETS_KEY:key,MFA_ENCRYPTION_KEY:'short'});
  assert.ok(errors.some(x=>x.includes('MFA_ENCRYPTION_KEY')));
});
