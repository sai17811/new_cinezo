/** Cinezo release safety checks. No secrets are printed. */
export function validateReleaseConfiguration(env = process.env) {
  const problems = [];
  const stage = env.APP_ENV;
  if (!['local', 'staging', 'production'].includes(stage)) problems.push('APP_ENV must be local, staging, or production');
  if (stage !== 'local' && !env.DATABASE_URL) problems.push('DATABASE_URL is required outside local development');
  if (stage === 'production') {
    // Theatres connect their own Razorpay accounts (packages/core/src/gateway.ts), which only accepts
    // test keys until live payments are certified. A deploy must never assume live money works.
    problems.push('LIVE PAYMENTS NOT CERTIFIED: theatres can only connect Razorpay test keys, and live checkout, refunds and disputes have not been accepted with Razorpay. Do not deploy with real customers.');
  }
  if (stage === 'staging') {
    if (env.PAYMENTS_MODE !== 'razorpay-test') problems.push('Staging requires PAYMENTS_MODE=razorpay-test');
    // Each theatre's Razorpay secrets are stored encrypted with this key (packages/core/src/secrets.ts).
    if (!env.CINEZO_SECRETS_KEY) problems.push('Staging requires CINEZO_SECRETS_KEY to encrypt theatre payment credentials');
    else if (Buffer.from(env.CINEZO_SECRETS_KEY, 'base64').length !== 32) problems.push('CINEZO_SECRETS_KEY must be 32 random bytes, base64-encoded');
    // Admins and managers enrol an authenticator when accepting an invite; its seed is encrypted with this key.
    if (!/^[0-9a-f]{64}$/i.test(env.MFA_ENCRYPTION_KEY ?? '')) problems.push('Staging requires MFA_ENCRYPTION_KEY: 32 random bytes as 64 hex characters');
    for (const name of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'])
      if (env[name]) problems.push(`${name} is no longer used: each theatre connects its own Razorpay account. Remove it.`);
  }
  if (stage === 'local' && env.PAYMENTS_MODE !== 'fixture') problems.push('Local development requires PAYMENTS_MODE=fixture');
  return problems;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const errors = validateReleaseConfiguration();
  if (errors.length) {
    console.error('Cinezo release preflight FAILED:\n' + errors.map(x => `- ${x}`).join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`Cinezo ${process.env.APP_ENV} configuration preflight passed (does not certify payment flows or production readiness).`);
  }
}
