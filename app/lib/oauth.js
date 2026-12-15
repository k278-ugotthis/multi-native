const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const child_process = require('node:child_process');
const { OAUTH_SCOPES, getAgyClient } = require('./agyclient.js');

let currentFlow = null;

function generatePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function buildAuthUrl({ clientId, redirectUri, state, codeChallenge }) {
  const params = new URLSearchParams();
  params.set('client_id', clientId);
  params.set('redirect_uri', redirectUri);
  params.set('response_type', 'code');
  params.set('scope', OAUTH_SCOPES.join(' '));
  params.set('code_challenge', codeChallenge);
  params.set('code_challenge_method', 'S256');
  params.set('access_type', 'offline');
  params.set('prompt', 'consent select_account');
  params.set('state', state);

  return `https://accounts.google.com/o/oauth2/auth?${params.toString()}`;
}

function renderHtmlResponse(title, message, isSuccess = true) {
  const color = isSuccess ? '#22c55e' : '#ef4444';
  const bg = '#0a0a0a';
  const cardBg = '#141414';
  const border = '#262626';

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: ${bg}; color: #e5e5e5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { background: ${cardBg}; border: 1px solid ${border}; border-radius: 12px; padding: 28px 36px; max-width: 440px; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,0.5); }
    h2 { color: ${color}; font-size: 18px; margin-top: 0; margin-bottom: 12px; }
    p { font-size: 14px; color: #a3a3a3; line-height: 1.5; margin-bottom: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${title}</h2>
    <p>${message}</p>
  </div>
</body>
</html>`;
}

function openUrlInBrowser(url) {
  // Windows: dùng rundll32 — `cmd /c start` cắt URL tại ký tự & (mất response_type/scope).
  if (process.platform === 'win32') {
    child_process.spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    child_process.execFile('open', [url], { detached: true }, () => {});
  } else {
    child_process.execFile('xdg-open', [url], { detached: true }, () => {});
  }
}

function writeAtomicJson(filePath, data) {
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.tmp-${path.basename(filePath)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    fs.copyFileSync(tempPath, filePath);
    try { fs.unlinkSync(tempPath); } catch (e) {}
  }
}

/**
 * Starts a new OAuth login flow for adding an account via browser.
 */
async function startAuthFlow(options = {}) {
  const {
    geminiDir,
    dryRun = false,
    onLog = () => {},
    onAccountAdded = () => {},
    openBrowser = true,
    sanitizeSlug,
    resolveAccountDir
  } = options;

  if (currentFlow) {
    cancelAuthFlow();
  }

  const client = getAgyClient();
  const state = crypto.randomBytes(32).toString('base64url');
  const { verifier, challenge } = generatePkce();
  const flowId = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    const tempServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }

        const receivedState = reqUrl.searchParams.get('state');
        const code = reqUrl.searchParams.get('code');
        const errorParam = reqUrl.searchParams.get('error');

        if (!receivedState || receivedState !== state) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = 'State không khớp (lỗi bảo mật)';
          }
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Lỗi xác thực', 'Mã xác thực không hợp lệ. Vui lòng thử lại từ đầu.', false));
          cleanupServer(500);
          return;
        }

        if (errorParam) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = `Đăng nhập bị hủy hoặc từ chối (${errorParam})`;
          }
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Đăng nhập bị hủy', `Google phản hồi: ${errorParam}. Bạn có thể đóng trang này.`, false));
          cleanupServer(500);
          return;
        }

        if (!code) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = 'Không nhận được authorization code';
          }
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Lỗi đăng nhập', 'Không nhận được authorization code từ Google.', false));
          cleanupServer(500);
          return;
        }

        // Exchange code for tokens
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: client.clientId,
            client_secret: client.clientSecret,
            code: code,
            code_verifier: verifier,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri
          }),
          signal: AbortSignal.timeout(12000)
        });

        if (!tokenRes.ok) {
          let errDetail = `HTTP ${tokenRes.status}`;
          try {
            const errJson = await tokenRes.json();
            if (errJson && errJson.error) {
              errDetail += ` (${errJson.error}${errJson.error_description ? ': ' + errJson.error_description : ''})`;
            }
          } catch (e) {}
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = `Đổi token thất bại: ${errDetail}`;
          }
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Lỗi đổi token', `Không thể lấy token từ Google (${errDetail}).`, false));
          cleanupServer(500);
          return;
        }

        const tokenData = await tokenRes.json();
        const accessToken = tokenData.access_token;
        const refreshToken = tokenData.refresh_token;
        const expiresIn = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;

        // Fetch userinfo
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(8000)
        });

        let email = null;
        let hd = null;
        if (userInfoRes.ok) {
          const uInfo = await userInfoRes.json();
          if (uInfo && typeof uInfo.email === 'string') {
            email = uInfo.email.toLowerCase();
            hd = (typeof uInfo.hd === 'string' && uInfo.hd) ? uInfo.hd : null;
          }
        }

        // Fallback email from id_token if needed
        if (!email && tokenData.id_token) {
          try {
            const parts = tokenData.id_token.split('.');
            if (parts.length >= 2) {
              const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
              if (payload && typeof payload.email === 'string') {
                email = payload.email.toLowerCase();
                hd = (typeof payload.hd === 'string' && payload.hd) ? payload.hd : null;
              }
            }
          } catch (e) {}
        }

        if (!email) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = 'Không xác định được email từ thông tin tài khoản Google';
          }
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Lỗi người dùng', 'Không xác định được địa chỉ email tài khoản.', false));
          cleanupServer(500);
          return;
        }

        const slug = sanitizeSlug ? sanitizeSlug(email) : email.toLowerCase().replace(/[^a-z0-9@._-]/g, '-');
        const targetDir = resolveAccountDir ? resolveAccountDir(slug) : path.join(geminiDir, 'accounts', slug);

        if (!targetDir) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'error';
            currentFlow.error = 'Đường dẫn thư mục profile không hợp lệ';
          }
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Lỗi profile', 'Đường dẫn profile không hợp lệ.', false));
          cleanupServer(500);
          return;
        }

        if (fs.existsSync(targetDir)) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'ok';
            currentFlow.email = email;
            currentFlow.note = 'Profile đã tồn tại — bỏ qua (không ghi đè)';
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('Tài khoản đã tồn tại', `Tài khoản ${email} đã có trong danh sách. Bạn có thể đóng trang này.`, true));
          cleanupServer(500);
          return;
        }

        if (dryRun) {
          if (currentFlow && currentFlow.flowId === flowId) {
            currentFlow.status = 'ok';
            currentFlow.email = email;
            currentFlow.note = 'DRY-RUN: không ghi file';
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHtmlResponse('DRY-RUN', `Đã xác thực ${email} (DRY-RUN — không ghi file).`, true));
          cleanupServer(500);
          return;
        }

        // Create profile folder and write token files atomically
        fs.mkdirSync(targetDir, { recursive: true });

        const oauthCreds = {
          access_token: accessToken,
          refresh_token: refreshToken,
          expiry_date: Date.now() + expiresIn * 1000,
          token_type: tokenData.token_type || 'Bearer',
          source: 'browser-oauth'
        };

        const googleAccounts = [
          {
            email: email,
            account_type: hd ? 'workspace' : 'consumer'
          }
        ];

        writeAtomicJson(path.join(targetDir, 'oauth_creds.json'), oauthCreds);
        writeAtomicJson(path.join(targetDir, 'google_accounts.json'), googleAccounts);

        onAccountAdded(email);
        onLog(`Thêm tài khoản ${email} qua trình duyệt`);

        if (currentFlow && currentFlow.flowId === flowId) {
          currentFlow.status = 'ok';
          currentFlow.email = email;
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderHtmlResponse('Đăng nhập thành công', `Đã thêm ${email}. Bạn có thể đóng trang này.`, true));
        cleanupServer(500);

      } catch (err) {
        if (currentFlow && currentFlow.flowId === flowId) {
          currentFlow.status = 'error';
          currentFlow.error = err.message || 'Lỗi xử lý xác thực';
        }
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderHtmlResponse('Lỗi hệ thống', `Lỗi xử lý: ${err.message}`, false));
        cleanupServer(500);
      }
    });

    let redirectUri = '';
    let timeoutHandle = null;

    const cleanupServer = (delayMs = 0) => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      setTimeout(() => {
        try {
          tempServer.close();
        } catch (e) {}
      }, delayMs);
    };

    tempServer.on('error', (err) => {
      if (currentFlow && currentFlow.flowId === flowId) {
        currentFlow.status = 'error';
        currentFlow.error = `Không thể mở cổng callback: ${err.message}`;
      }
      cleanupServer();
      reject(err);
    });

    tempServer.listen(0, '127.0.0.1', () => {
      const port = tempServer.address().port;
      redirectUri = `http://127.0.0.1:${port}/callback`;

      const authUrl = buildAuthUrl({
        clientId: client.clientId,
        redirectUri,
        state,
        codeChallenge: challenge
      });

      timeoutHandle = setTimeout(() => {
        if (currentFlow && currentFlow.flowId === flowId && currentFlow.status === 'pending') {
          currentFlow.status = 'error';
          currentFlow.error = 'Hết thời gian chờ đăng nhập';
          cleanupServer();
        }
      }, 5 * 60 * 1000);

      currentFlow = {
        flowId,
        status: 'pending',
        server: tempServer,
        timeoutHandle,
        startedAt: Date.now(),
        email: null,
        note: null,
        error: null
      };

      if (openBrowser) {
        openUrlInBrowser(authUrl);
      }

      resolve({
        ok: true,
        flowId,
        url: authUrl
      });
    });
  });
}

/**
 * Returns the status of the current or latest OAuth flow.
 */
function getAuthStatus() {
  if (!currentFlow) {
    return { status: 'idle' };
  }
  return {
    status: currentFlow.status,
    flowId: currentFlow.flowId,
    email: currentFlow.email,
    note: currentFlow.note,
    error: currentFlow.error
  };
}

/**
 * Cancels and cleans up the active OAuth flow if any.
 */
function cancelAuthFlow() {
  if (currentFlow) {
    if (currentFlow.timeoutHandle) {
      clearTimeout(currentFlow.timeoutHandle);
      currentFlow.timeoutHandle = null;
    }
    if (currentFlow.server) {
      try {
        currentFlow.server.close();
      } catch (e) {}
    }
    currentFlow = null;
  }
}

module.exports = {
  generatePkce,
  buildAuthUrl,
  startAuthFlow,
  getAuthStatus,
  cancelAuthFlow
};
