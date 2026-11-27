import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedMutationOrigin, permittedHost, readCookie } from '../apps/api/src/middleware/requestSecurity.ts';
test('same-host browser submissions are accepted', () => assert.equal(allowedMutationOrigin('https://app.cinezo.in', 'app.cinezo.in', 'staging', ''), true));
test('cross-site browser submissions are rejected', () => assert.equal(allowedMutationOrigin('https://other.example', 'app.cinezo.in', 'staging', ''), false));
test('malformed Origin cannot crash request handling', () => assert.equal(allowedMutationOrigin('no-url', 'app.cinezo.in', 'staging', ''), false));
test('localhost Vite exception only applies during explicit local development', () => {
  assert.equal(allowedMutationOrigin('http://localhost:5173', 'localhost:3100', 'local', '1'), true);
  assert.equal(allowedMutationOrigin('http://localhost:5173', 'localhost:3100', 'staging', '1'), false);
});
test('Vite exception follows the fallback port chosen by npm run dev', () => {
  assert.equal(allowedMutationOrigin('http://127.0.0.1:5174', '127.0.0.1:3101', 'local', '1', '5174'), true);
  assert.equal(allowedMutationOrigin('http://127.0.0.1:5173', '127.0.0.1:3101', 'local', '1', '5174'), false);
  assert.equal(allowedMutationOrigin('http://127.0.0.1:5174', '127.0.0.1:3101', 'staging', '1', '5174'), false);
  assert.equal(allowedMutationOrigin('http://127.0.0.1:5173', '127.0.0.1:3100', 'local', '1', 'bogus'), true);
});
test('cookie parser handles conventional spacing', () => assert.equal(readCookie('x=a;pilot_session=secret; y=z','pilot_session'),'secret'));
test('configured hostname is enforced', () => {
  assert.equal(permittedHost('app.cinezo.in','app.cinezo.in'),true);
  assert.equal(permittedHost('evil.example','app.cinezo.in'),false);
});
import { decoyHash, matches, passwordHash } from '../packages/core/src/auth.ts';
test('password check is correct and never throws on malformed stored hashes', async () => {
  const stored = await passwordHash('correct horse battery');
  assert.equal(await matches('correct horse battery', stored), true);
  assert.equal(await matches('wrong password', stored), false);
  for (const bad of ['', 'nocolon', 'salt:', 'salt:abc', ':' + 'ab'.repeat(64)]) assert.equal(await matches('x', bad), false);
});
test('unknown accounts are compared against a real decoy hash', async () => {
  const decoy = await decoyHash();
  assert.match(decoy, /^[a-f0-9]{32}:[a-f0-9]{128}$/);
  assert.equal(await decoyHash(), decoy);
  assert.equal(await matches('anything', decoy), false);
});
