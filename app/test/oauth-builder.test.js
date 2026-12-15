const crypto = require('node:crypto');
const { generatePkce, buildAuthUrl } = require('../lib/oauth.js');
const { OAUTH_SCOPES, getAgyClient } = require('../lib/agyclient.js');

function testPkceAndUrl() {
  console.log('--- Testing PKCE and OAuth URL Builder ---');

  // Test 1: PKCE challenge generation
  const { verifier, challenge } = generatePkce();
  const expectedChallenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  if (challenge !== expectedChallenge) {
    console.error('FAIL: PKCE challenge mismatch');
    process.exit(1);
  }
  console.log('PASS: PKCE challenge equals base64url(sha256(verifier))');

  // Test 2: Build auth URL
  const client = getAgyClient();
  const state = crypto.randomBytes(16).toString('base64url');
  const redirectUri = 'http://127.0.0.1:54321/callback';

  const authUrl = buildAuthUrl({
    clientId: client.clientId,
    redirectUri,
    state,
    codeChallenge: challenge
  });

  const parsed = new URL(authUrl);
  console.log('Host:', parsed.origin + parsed.pathname);

  if (parsed.origin + parsed.pathname !== 'https://accounts.google.com/o/oauth2/auth') {
    console.error('FAIL: Base URL mismatch');
    process.exit(1);
  }

  const params = parsed.searchParams;
  const assertions = [
    ['client_id', client.clientId],
    ['redirect_uri', redirectUri],
    ['response_type', 'code'],
    ['code_challenge', challenge],
    ['code_challenge_method', 'S256'],
    ['access_type', 'offline'],
    ['prompt', 'consent select_account'],
    ['state', state]
  ];

  for (const [key, expectedVal] of assertions) {
    const val = params.get(key);
    if (val !== expectedVal) {
      console.error(`FAIL: Param ${key} mismatch. Expected: ${expectedVal}, Got: ${val}`);
      process.exit(1);
    }
    console.log(`PASS: Param ${key} matches expected value`);
  }

  const scopeParam = params.get('scope') || '';
  const parsedScopes = scopeParam.split(' ').filter(Boolean);
  console.log(`Scopes found: ${parsedScopes.length} (expected: 9)`);

  if (parsedScopes.length !== 9) {
    console.error(`FAIL: Expected 9 scopes, found ${parsedScopes.length}`);
    process.exit(1);
  }

  for (const requiredScope of OAUTH_SCOPES) {
    if (!parsedScopes.includes(requiredScope)) {
      console.error(`FAIL: Missing required scope: ${requiredScope}`);
      process.exit(1);
    }
  }
  console.log('PASS: All 9 scopes present and properly formatted');

  console.log('ALL OAUTH BUILDER TESTS PASSED');
}

testPkceAndUrl();
