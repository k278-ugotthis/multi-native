const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { getAgyClient, refreshAccessToken } = require('../lib/agyclient.js');

async function main() {
  console.log('--- Checking Antigravity OAuth Client ---');
  const client = getAgyClient();
  console.log('client_id:', client.clientId);
  console.log('client_secret: GOCSPX-... (length: ' + client.clientSecret.length + ' chars, nội dung được ẩn)');

  const geminiDir = process.env.GEMINI_DIR
    ? (process.env.GEMINI_DIR.startsWith('~')
        ? path.join(os.homedir(), process.env.GEMINI_DIR.slice(1))
        : path.resolve(process.env.GEMINI_DIR))
    : path.join(os.homedir(), '.gemini');

  const targetEmail = process.env.MULTI_NATIVE_TEST_EMAIL;
  if (!targetEmail) {
    console.log('Đặt MULTI_NATIVE_TEST_EMAIL=<email> để chọn profile cần kiểm tra.');
    console.log('Ví dụ: set MULTI_NATIVE_TEST_EMAIL=you@gmail.com && node app/test/agy-client.js');
    return;
  }

  const profileDir = path.join(geminiDir, 'accounts', String(targetEmail).toLowerCase());
  const credsPath = path.join(profileDir, 'oauth_creds.json');

  if (!fs.existsSync(credsPath)) {
    console.log('Profile oauth_creds.json not found at:', credsPath);
    return;
  }

  const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
  if (!creds.refresh_token) {
    console.error('No refresh_token found in profile');
    process.exit(1);
  }

  console.log('\n--- Refreshing token with scanned client ---');
  const refreshResult = await refreshAccessToken(creds.refresh_token);
  if (!refreshResult.ok) {
    console.error('Refresh failed:', refreshResult.error);
    process.exit(1);
  }

  console.log('Refresh status: SUCCESS');
  console.log('expires_in (seconds):', refreshResult.expiresIn);
  console.log('Calculated expiry:', new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString());

  console.log('\n--- Testing daily retrieveUserQuotaSummary ---');
  try {
    const quotaRes = await fetch('https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${refreshResult.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: '{}',
      signal: AbortSignal.timeout(10000)
    });

    console.log('daily-cloudcode-pa HTTP status:', quotaRes.status);
    const quotaJson = await quotaRes.json();
    if (quotaRes.status === 429) {
      console.log('429 RESOURCE_EXHAUSTED returned (expected rate limit on consumer / backoff required)');
    } else if (quotaRes.ok) {
      const groups = quotaJson.groups || (quotaJson.response && quotaJson.response.groups) || [];
      console.log(`Groups returned: ${groups.length}`);
      for (const g of groups) {
        console.log(`- Group: "${g.displayName}"`);
        for (const b of (g.buckets || [])) {
          const pct = Math.round((b.remainingFraction ?? 0) * 100);
          console.log(`   Bucket [${b.window || b.bucketId}]: ${pct}% (reset: ${b.resetTime || 'N/A'})`);
        }
      }
    } else {
      console.log('Response body keys:', Object.keys(quotaJson));
    }
  } catch (err) {
    console.log('Quota request error:', err.message);
  }
}

main().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
