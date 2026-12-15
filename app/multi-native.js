#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const child_process = require('node:child_process');
const { version: VERSION } = require('../package.json');

const { readBlob, writeBlob, deleteCredential } = require('./lib/keyring.js');
const { getAgyClient, refreshAccessToken, fetchUserInfo } = require('./lib/agyclient.js');
const { startAuthFlow, getAuthStatus } = require('./lib/oauth.js');
const { rpcCall, discoverRpcEndpoints, invalidateRpcCache, getServicesStatus, getAuthProcesses } = require('./lib/services.js');

// Environment configuration
function resolveHomePath(p) {
  if (!p) return path.join(os.homedir(), '.gemini');
  if (p.startsWith('~')) {
    return path.join(os.homedir(), p.slice(1));
  }
  return path.resolve(p);
}

const GEMINI_DIR = resolveHomePath(process.env.GEMINI_DIR);
const SIGNAL_MODE = process.env.SIGNAL_MODE || 'auto';
const DRY_RUN = process.env.DRY_RUN === '1';
const TOKEN_FILES = process.env.TOKEN_FILES
  ? process.env.TOKEN_FILES.split(',').map(s => s.trim()).filter(Boolean)
  : ['oauth_creds.json', 'google_accounts.json', 'antigravity_oauth_token.json'];

// Settings persistence (lastSwitchAt)
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
let settings = { lastSwitchAt: 0 };

try {
  if (fs.existsSync(SETTINGS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
    if (typeof saved.lastSwitchAt === 'number') settings.lastSwitchAt = saved.lastSwitchAt;
  }
} catch (e) {}

function persistSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (e) {}
}

// In-memory logs (newest first, capped at 30)
const logs = [];

function getTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `[${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}]`;
}

function addLog(msg) {
  const line = `${getTimestamp()} ${msg}`;
  logs.unshift(line);
  if (logs.length > 30) {
    logs.length = 30;
  }
  console.log(line);
}

// Initial boot logs
const EARLY_ARGV = process.argv.slice(2);
const SILENT_BOOT = ['--version', '-v', '--help', '-h', 'help'].includes(EARLY_ARGV[0] || '');
const initialModeStr = DRY_RUN ? 'dry-run' : (SIGNAL_MODE === 'auto' ? 'auto' : SIGNAL_MODE);
if (!SILENT_BOOT) {
  addLog(`multi-native v${VERSION} · GEMINI_DIR=${GEMINI_DIR} · mode=${initialModeStr}`);
  addLog('Sẵn sàng · chuyển tài khoản qua keyring + restart language server');
}

// Helper: sanitize slug (lowercase, keep @ . _ -, replace other chars with -)
function sanitizeSlug(email) {
  if (!email || typeof email !== 'string') return 'unknown';
  let s = email.toLowerCase().replace(/[^a-z0-9@._-]/g, '-').replace(/-+/g, '-');
  s = s.replace(/^\.+|\.+$/g, '');
  return s || 'unknown';
}

// Helper: strict slug validation — blocks path traversal ('..', slashes, hidden dirs)
function isValidSlug(slug) {
  if (!slug || typeof slug !== 'string') return false;
  if (slug === '.' || slug === '..') return false;
  if (slug.includes('/') || slug.includes('\\')) return false;
  if (!/^[a-zA-Z0-9@._-]+$/.test(slug)) return false;
  if (slug.startsWith('.') || slug.endsWith('.')) return false;
  return true;
}

// Helper: resolve a profile dir safely; null when the slug is invalid or escapes accounts/
function resolveAccountDir(slug) {
  if (!isValidSlug(slug)) return null;
  const accountsDir = path.resolve(GEMINI_DIR, 'accounts');
  const target = path.resolve(accountsDir, slug);
  if (target !== accountsDir && !target.startsWith(accountsDir + path.sep)) return null;
  return target;
}

// Serialize mutating operations (switch/delete/restore/auto-switch)
let mutexTail = Promise.resolve();
function runExclusive(fn) {
  const run = mutexTail.then(fn, fn);
  mutexTail = run.then(() => {}, () => {});
  return run;
}

// Helper: format Date to RFC3339 string with local timezone offset (Fact 3)
function toRfc3339WithOffset(dateOrMs) {
  const d = typeof dateOrMs === 'number' ? new Date(dateOrMs) : (dateOrMs || new Date());
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  const seconds = pad(d.getSeconds());
  const millis = pad(d.getMilliseconds(), 3);

  const tzOffsetMin = -d.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzOffsetMin);
  const tzHours = pad(Math.floor(absMin / 60));
  const tzMins = pad(absMin % 60);
  const tzStr = `${sign}${tzHours}:${tzMins}`;

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${millis}0000${tzStr}`;
}

// Parse credential JSON from blob text
function parseCredentialJson(text) {
  try {
    const j = JSON.parse(text);
    const t = (j && typeof j.token === 'object' && j.token) ? j.token : j;
    if (!t || typeof t !== 'object') return null;
    let expiryMs = null;
    if (typeof t.expiry_date === 'number') {
      expiryMs = t.expiry_date;
    } else if (typeof t.expiry === 'string') {
      const ms = Date.parse(t.expiry);
      if (!isNaN(ms)) expiryMs = ms;
    }
    if (!t.access_token && !t.refresh_token) return null;
    return {
      accessToken: t.access_token || null,
      refreshToken: t.refresh_token || null,
      expiryMs,
      idToken: t.id_token || null,
      authMethod: (j && typeof j.auth_method === 'string') ? j.auth_method : null
    };
  } catch (e) {
    return null;
  }
}

// Helper: atomic copy to destination file
function copyFileAtomic(srcPath, destPath) {
  const destDir = path.dirname(destPath);
  const tempName = `.tmp-${path.basename(destPath)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const tempPath = path.join(destDir, tempName);

  fs.copyFileSync(srcPath, tempPath);
  try {
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    fs.copyFileSync(tempPath, destPath);
    try { fs.unlinkSync(tempPath); } catch (e) {}
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.tmp-${path.basename(filePath)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  try {
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    fs.copyFileSync(tempPath, filePath);
    try { fs.unlinkSync(tempPath); } catch (e) {}
  }
}

// Helper: parse email from google_accounts.json
function readEmailFromDir(dirPath) {
  try {
    const filePath = path.join(dirPath, 'google_accounts.json');
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (Array.isArray(data) && data.length > 0) {
        const first = data[0];
        if (first && typeof first.email === 'string') return first.email.toLowerCase();
        if (first && typeof first.account === 'string') return first.account.toLowerCase();
      } else if (data && typeof data.email === 'string') {
        return data.email.toLowerCase();
      }
    }
  } catch (err) {}
  return null;
}

// Helper: get active token files status in GEMINI_DIR
function getActiveTokenFiles() {
  return TOKEN_FILES.map(name => {
    const filePath = path.join(GEMINI_DIR, name);
    let exists = false;
    let size = 0;
    let mtime = null;
    try {
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        exists = stat.isFile();
        size = stat.size;
        mtime = stat.mtime.toISOString();
      }
    } catch (e) {}
    return { name, exists, size, mtime };
  });
}

// Enumerate credential targets in Windows Credential Manager
function enumerateCredentialTargets() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    child_process.execFile('cmdkey.exe', ['/list'], { windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const targets = new Set();
      const re = /target=([^\r\n]+)/gi;
      let m;
      while ((m = re.exec(stdout))) {
        const t = m[1].trim();
        if (/gemini|antigravity/i.test(t)) targets.add(t.replace(/^LegacyGeneric:target=/i, ''));
      }
      resolve([...targets]);
    });
  });
}

// Detect auth sources on current machine
async function detectAuthSources() {
  const files = getActiveTokenFiles().some(f => f.exists);
  const credentialTargets = await enumerateCredentialTargets();
  return {
    platform: process.platform,
    files,
    credentialTargets,
    note: process.platform === 'win32'
      ? 'Windows Credential Manager (gemini:antigravity) — nguồn auth thực tế của Antigravity.'
      : 'Token files trong ~/.gemini.'
  };
}

// Helper: scan accounts from accounts/ directory on disk
function scanAccountsFromDisk() {
  const accountsDir = path.join(GEMINI_DIR, 'accounts');
  if (!fs.existsSync(accountsDir)) {
    return [];
  }
  let entries = [];
  try {
    entries = fs.readdirSync(accountsDir, { withFileTypes: true });
  } catch (e) {
    return [];
  }

  const list = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue; // ignore .trash
    const dir = path.join(accountsDir, entry.name);
    const presentFiles = [];
    const missingFiles = [];
    let newestMtime = null;

    for (const fname of TOKEN_FILES) {
      const fpath = path.join(dir, fname);
      try {
        if (fs.existsSync(fpath)) {
          const stat = fs.statSync(fpath);
          if (stat.isFile()) {
            presentFiles.push(fname);
            if (!newestMtime || stat.mtime > newestMtime) {
              newestMtime = stat.mtime;
            }
          } else {
            missingFiles.push(fname);
          }
        } else {
          missingFiles.push(fname);
        }
      } catch (e) {
        missingFiles.push(fname);
      }
    }

    if (presentFiles.length === 0) {
      continue;
    }

    let email = readEmailFromDir(dir);
    if (!email) {
      email = entry.name;
    }

    let accountType = null;
    try {
      const gaRaw = JSON.parse(fs.readFileSync(path.join(dir, 'google_accounts.json'), 'utf-8'));
      const first = Array.isArray(gaRaw) ? gaRaw[0] : gaRaw;
      if (first && typeof first.account_type === 'string' && first.account_type) {
        accountType = first.account_type;
      }
    } catch (e) {}

    // Deduplicate profiles by email: keep the newest
    const dupe = list.find(x => x.email.toLowerCase() === email.toLowerCase());
    if (dupe) {
      const thisTime = newestMtime ? newestMtime.toISOString() : '';
      if (thisTime && thisTime > (dupe.capturedAt || '')) {
        list.splice(list.indexOf(dupe), 1);
        list.push({
          id: entry.name,
          email,
          dir,
          files: presentFiles,
          missing: missingFiles,
          accountType,
          capturedAt: thisTime,
          quota
        });
      }
      continue;
    }

    list.push({
      id: entry.name,
      email,
      dir,
      files: presentFiles,
      missing: missingFiles,
      accountType,
      capturedAt: newestMtime ? newestMtime.toISOString() : new Date().toISOString()
    });
  }
  return list;
}

// Signal language server processes
async function signalLanguageServer(processes) {
  if (!processes || processes.length === 0) {
    addLog('Không tìm thấy tiến trình language_server đang chạy');
    return [];
  }
  const signaledPids = [];
  const pidsStr = processes.map(p => p.pid).join(', ');

  if (DRY_RUN) {
    addLog(`[DRY-RUN] Sẽ signal language_server (pid ${pidsStr}) · ${SIGNAL_MODE}`);
    return processes.map(p => p.pid);
  }

  if (SIGNAL_MODE === 'off') {
    addLog(`SIGNAL_MODE=off · bỏ qua signal language_server (pid ${pidsStr})`);
    return [];
  }

  for (const proc of processes) {
    if (process.platform === 'win32') {
      await new Promise((res) => {
        child_process.execFile('taskkill.exe', ['/PID', String(proc.pid), '/F'], (err) => {
          if (!err) {
            signaledPids.push(proc.pid);
          } else {
            addLog(`Cảnh báo: không signal được language_server PID ${proc.pid} (${err.message})`);
          }
          res();
        });
      });
    } else {
      try {
        process.kill(proc.pid, 'SIGHUP');
        signaledPids.push(proc.pid);
      } catch (e) {
        addLog(`Cảnh báo: không gửi được SIGHUP tới PID ${proc.pid} (${e.message})`);
      }
    }
  }

  if (signaledPids.length > 0) {
    addLog(`Signal language_server (pid ${signaledPids.join(', ')}) · ${SIGNAL_MODE}`);
  } else {
    addLog('Không signal được tiến trình language_server nào');
  }
  return signaledPids;
}

// Step 2: Backup current active keyring blob into matching or new profile
async function backupCurrentToProfile() {
  if (process.platform !== 'win32') {
    return null;
  }

  const current = await readBlob('gemini:antigravity');
  if (!current || !current.blobBytes || current.blobBytes.length === 0) {
    return null;
  }

  const parsed = parseCredentialJson(current.blobText);
  if (!parsed) {
    return { bytes: current.blobBytes, userName: current.userName || 'antigravity' };
  }

  // Determine active email
  let activeEmail = null;
  let hd = null;
  if (parsed.accessToken) {
    const info = await fetchUserInfo(parsed.accessToken);
    if (info && info.email) {
      activeEmail = info.email;
      hd = info.hd;
    }
  }

  if (!activeEmail && parsed.refreshToken) {
    const fresh = await refreshAccessToken(parsed.refreshToken);
    if (fresh.ok && fresh.accessToken) {
      const info = await fetchUserInfo(fresh.accessToken);
      if (info && info.email) {
        activeEmail = info.email;
        hd = info.hd;
      }
    }
  }

  if (activeEmail) {
    const slug = sanitizeSlug(activeEmail);
    const targetDir = resolveAccountDir(slug);
    if (targetDir) {
      if (!fs.existsSync(targetDir)) {
        if (!DRY_RUN) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
      }
      const accountType = hd ? 'workspace' : (parsed.authMethod || 'consumer');
      const oauthCreds = {
        access_token: parsed.accessToken,
        refresh_token: parsed.refreshToken,
        expiry_date: parsed.expiryMs || (Date.now() + 3600 * 1000),
        token_type: 'Bearer',
        source: 'keyring-backup'
      };
      const googleAccounts = [
        {
          email: activeEmail,
          account_type: accountType
        }
      ];
      if (!DRY_RUN) {
        writeJsonAtomic(path.join(targetDir, 'oauth_creds.json'), oauthCreds);
        writeJsonAtomic(path.join(targetDir, 'google_accounts.json'), googleAccounts);
      }
      addLog(`Backup keyring → profile ${activeEmail}`);
      return {
        email: activeEmail,
        slug,
        accountType,
        bytes: current.blobBytes,
        userName: current.userName || 'antigravity'
      };
    }
  }

  return { bytes: current.blobBytes, userName: current.userName || 'antigravity' };
}

// Call LS RPC GetUserStatus to get currently active email (http/https tự động theo endpoint)
async function callLsGetUserStatus(endpoint) {
  if (!endpoint) return null;
  try {
    return await rpcCall(endpoint, 'GetUserStatus');
  } catch (e) {
    return null;
  }
}

/**
 * Executes account switch pipeline (Task 3).
 * Order:
 * 1. Resolve target profile & refresh_token
 * 2. Backup current keyring blob to active profile
 * 3. Mint fresh access token with scanned AGY client
 * 4. Assemble keyring blob JSON UTF-8
 * 5. DRY_RUN check
 * 6. Write keyring blob
 * 7. Verify tier 1 (read blob back, fetch userinfo -> match target email). Rollback on mismatch.
 * 8. Secondary: copy token files into ~/.gemini atomically
 * 9. Signal language server
 * 10. Verify tier 2 (poll GetUserStatus up to 30s). Rollback if still old email.
 */
async function executeSwitch(id, options = {}) {
  const { isAuto = false } = options;
  const prefix = isAuto ? 'Auto-switch' : 'Switch';

  if (process.platform !== 'win32') {
    return { ok: false, status: 400, error: 'Chuyển tài khoản Antigravity chỉ hỗ trợ Windows (Windows Credential Manager)' };
  }

  if (!id || typeof id !== 'string') {
    return { ok: false, status: 400, error: 'Thiếu id tài khoản' };
  }

  const profileDir = resolveAccountDir(id);
  if (!profileDir || !fs.existsSync(profileDir)) {
    return { ok: false, status: 404, error: 'Không tìm thấy profile' };
  }

  // 1. Resolve target profile & tokens
  const credsPath = path.join(profileDir, 'oauth_creds.json');
  if (!fs.existsSync(credsPath)) {
    return { ok: false, status: 400, error: 'Profile không chứa oauth_creds.json' };
  }

  let targetCreds;
  try {
    targetCreds = JSON.parse(fs.readFileSync(credsPath, 'utf-8'));
  } catch (e) {
    return { ok: false, status: 400, error: 'Không parse được oauth_creds.json của profile đích' };
  }

  const targetRefreshToken = targetCreds && targetCreds.refresh_token;
  if (!targetRefreshToken) {
    return { ok: false, status: 400, error: 'Profile không chứa refresh_token hợp lệ' };
  }

  const targetEmail = readEmailFromDir(profileDir) || id;
  let targetAccountType = 'consumer';
  try {
    const gaRaw = JSON.parse(fs.readFileSync(path.join(profileDir, 'google_accounts.json'), 'utf-8'));
    const first = Array.isArray(gaRaw) ? gaRaw[0] : gaRaw;
    if (first && first.account_type) targetAccountType = first.account_type;
  } catch (e) {}

  const filesToCopy = [];
  for (const fname of TOKEN_FILES) {
    if (fs.existsSync(path.join(profileDir, fname))) {
      filesToCopy.push(fname);
    }
  }

  // 2. Backup current keyring blob
  let backup = null;
  if (process.platform === 'win32') {
    backup = await backupCurrentToProfile();
  }
  const backedUpBytes = backup && backup.bytes;
  const backedUpUserName = (backup && backup.userName) || 'antigravity';

  // 3. Mint fresh access_token for target account
  const mintRes = await refreshAccessToken(targetRefreshToken);
  if (!mintRes.ok || !mintRes.accessToken) {
    const errMsg = `Không refresh được token của tài khoản đích (${mintRes.error || 'Lỗi OAuth'})`;
    addLog(`${prefix} lỗi: ${errMsg}`);
    return { ok: false, status: 502, error: errMsg };
  }

  // Update target profile with fresh access token
  targetCreds.access_token = mintRes.accessToken;
  targetCreds.expiry_date = Date.now() + (mintRes.expiresIn || 3600) * 1000;
  if (!DRY_RUN) {
    try {
      writeJsonAtomic(credsPath, targetCreds);
    } catch (e) {}
  }

  // 4. Assemble keyring blob JSON UTF-8
  const authMethod = targetAccountType === 'workspace' ? 'workspace' : 'consumer';
  const expiryIso = toRfc3339WithOffset(Date.now() + (mintRes.expiresIn || 3600) * 1000);
  const blobObj = {
    token: {
      access_token: mintRes.accessToken,
      token_type: 'Bearer',
      refresh_token: targetRefreshToken,
      expiry: expiryIso
    },
    auth_method: authMethod
  };
  const blobBytes = Buffer.from(JSON.stringify(blobObj), 'utf8');

  // 5. DRY_RUN check
  if (DRY_RUN) {
    addLog(`[DRY-RUN] Backup keyring → profile ${backup?.email || 'unknown'}`);
    addLog(`[DRY-RUN] Mint token mới cho ${targetEmail}`);
    addLog(`[DRY-RUN] Assemble blob (${blobBytes.length} bytes) · auth_method=${authMethod}`);
    addLog(`[DRY-RUN] Sẽ ghi keyring gemini:antigravity`);
    addLog(`[DRY-RUN] Sẽ copy token files (${filesToCopy.join(', ')}) → ~/.gemini`);
    addLog(`[DRY-RUN] Sẽ signal language_server · ${SIGNAL_MODE}`);
    return {
      ok: true,
      id,
      dryRun: true,
      copied: filesToCopy,
      signaled: [],
      mode: SIGNAL_MODE,
      verified: true
    };
  }

  // 6. Write keyring
  if (process.platform === 'win32') {
    try {
      await writeBlob('gemini:antigravity', 'antigravity', blobBytes);
      addLog(`Ghi keyring gemini:antigravity thành công (${blobBytes.length} bytes)`);
    } catch (err) {
      addLog(`Lỗi ghi keyring: ${err.message}`);
      return { ok: false, status: 500, error: `Lỗi ghi keyring: ${err.message}` };
    }

    // 7. Verify tier 1: read blob back, parse, userinfo
    const verifyCred = await readBlob('gemini:antigravity');
    let verifyOk = false;
    if (verifyCred && verifyCred.blobBytes) {
      const parsedVerify = parseCredentialJson(verifyCred.blobText);
      if (parsedVerify && parsedVerify.accessToken) {
        const uInfo = await fetchUserInfo(parsedVerify.accessToken);
        if (uInfo && uInfo.email && uInfo.email.toLowerCase() === targetEmail.toLowerCase()) {
          verifyOk = true;
        }
      }
    }

    if (!verifyOk) {
      // Rollback keyring to backup
      if (backedUpBytes) {
        try {
          await writeBlob('gemini:antigravity', backedUpUserName, backedUpBytes);
        } catch (e) {}
      }
      addLog('Ghi keyring thất bại (xác minh tier 1 không khớp email đích) — đã hoàn tác');
      return { ok: false, status: 500, error: 'Ghi keyring thất bại — đã hoàn tác' };
    }
  }

  // 8. Secondary: copy profile token files into ~/.gemini
  for (const fname of filesToCopy) {
    const src = path.join(profileDir, fname);
    const dest = path.join(GEMINI_DIR, fname);
    copyFileAtomic(src, dest);
  }
  addLog(`Copy token files (phụ) — bước quyết định là ghi keyring · ${filesToCopy.join(', ')}`);

  // 9. Signal language server
  const processes = await getAuthProcesses();
  const signaled = await signalLanguageServer(processes);
  addLog('Signal language_server (bước quyết định hiệu lực)');

  // 10. Verify tier 2 (poll GetUserStatus if signaled)
  let verified = true;
  let verifyNote = null;

  if (signaled.length > 0 && process.platform === 'win32') {
    verified = false;
    invalidateRpcCache();

    // Poll GetUserStatus every 2s up to 30s
    const startTime = Date.now();
    let oldEmailSeenCount = 0;

    while (Date.now() - startTime < 30000) {
      await new Promise(r => setTimeout(r, 2000));
      const hub = await discoverRpcEndpoints();
      if (hub) {
        const status = await callLsGetUserStatus(hub);
        const lsEmail = status && status.userStatus && typeof status.userStatus.email === 'string'
          ? status.userStatus.email.toLowerCase() : null;

        if (lsEmail && lsEmail === targetEmail.toLowerCase()) {
          verified = true;
          addLog(`Xác minh tier 2 thành công · LS phản hồi email ${lsEmail}`);
          break;
        }

        if (lsEmail && lsEmail !== targetEmail.toLowerCase()) {
          oldEmailSeenCount++;
          if (oldEmailSeenCount >= 3) {
            // Rollback keyring and signal again
            if (backedUpBytes) {
              try {
                await writeBlob('gemini:antigravity', backedUpUserName, backedUpBytes);
                await signalLanguageServer(await getAuthProcesses());
              } catch (e) {}
            }
            addLog('LS vẫn báo email cũ — đã hoàn tác');
            return { ok: false, status: 500, error: 'LS vẫn báo email cũ — đã hoàn tác' };
          }
        }
      }
    }

    if (!verified) {
      verifyNote = 'LS chưa phản hồi — kiểm tra lại sau';
      addLog('LS chưa phản hồi sau 30s');
    }
  }

  addLog(`Chuyển tài khoản → ${targetEmail} thành công · token không được ghi vào log`);
  settings.lastSwitchAt = Date.now();
  persistSettings();

  return {
    ok: true,
    id,
    copied: filesToCopy,
    signaled,
    mode: SIGNAL_MODE,
    verified,
    note: verifyNote
  };
}

// Concurrency helper for quota fetching
async function mapConcurrent(items, limit, fn) {
  const results = [];
  const executing = new Set();
  for (const item of items) {
    const p = Promise.resolve().then(() => fn(item));
    results.push(p);
    executing.add(p);
    const clean = () => executing.delete(p);
    p.then(clean, clean);
    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }
  return Promise.all(results);
}


// ==================== CLI / TUI (multi-product) ====================
const readline = require('node:readline');
const claude = require('./lib/claude.js');

const IS_TTY = !!process.stdout.isTTY && !!process.stdin.isTTY;
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m',
  cyan: '\x1b[36m', gray: '\x1b[90m', white: '\x1b[97m'
};
function paint(text, ...codes) {
  return (IS_TTY && codes.length) ? codes.join('') + text + C.reset : text;
}

let menuLines = 0;
let selectedIndex = 0;
let servicesSnapshot = [];
let activeEmailSnapshot = null;
let busy = false;
let confirmRemove = false;
let confirmDontUse = false;
let mode = 'chooser';           // 'chooser' | 'antigravity' | 'claude'
let productIndex = 0;           // 0 = Antigravity, 1 = Claude
let claudeIndex = 0;
let claudeNote = null;

function clearMenu() {
  if (menuLines > 0) {
    process.stdout.write(`\x1b[${menuLines}A\x1b[J`);
  }
  menuLines = 0;
}

function servicesLine() {
  const svc = servicesSnapshot || [];
  return svc.length
    ? svc.map(s => `${s.name} ${s.ports.join('/')}${s.active ? ' ✓' : ''}`).join(' · ')
    : 'không phát hiện agy / language_server nào đang chạy';
}

// ---------- Antigravity ----------
function drawAntigravityMenu() {
  if (!IS_TTY) return;
  const rows = [];
  const accounts = scanAccountsFromDisk();
  const keyringEmail = activeEmailSnapshot;
  const svcText = servicesLine();

  rows.push(paint(' Antigravity — chuyển đổi tài khoản', C.bold, C.white));
  rows.push(paint(` Dịch vụ: ${svcText}`, C.dim));
  rows.push(paint(` Đang dùng: ${keyringEmail || 'không rõ'}`, C.cyan));
  rows.push('');
  rows.push(paint(' ↑/↓ di chuyển · Enter = chuyển · A = thêm · R = xóa · D = ngừng dùng · ESC = chọn sản phẩm · Q = thoát', C.dim));
  rows.push('');

  accounts.forEach((acc, i) => {
    const selected = i === selectedIndex;
    const isActive = keyringEmail && acc.email.toLowerCase() === keyringEmail.toLowerCase();
    const prefix = selected ? paint(' ❯ ', C.cyan) : '   ';
    const dot = paint('●', isActive ? C.green : C.gray);
    const email = isActive ? paint(acc.email, C.green) : acc.email;
    const tag = isActive ? paint(' ← đang dùng', C.dim) : '';
    const badge = acc.accountType === 'workspace' ? paint(' [Workspace]', C.cyan) : '';
    rows.push(`${prefix}${dot} ${email}${badge}${tag}`);
  });

  rows.push(paint(' ────────────────────────────────────────────', C.dim));
  const dontUseIdx = accounts.length;
  const addIdx = accounts.length + 1;
  const quitIdx = accounts.length + 2;
  if (confirmDontUse) rows.push(paint(' ! Nhấn Enter lần nữa để xác nhận gỡ credential khỏi máy (đăng xuất)', C.red, C.bold));
  if (selectedIndex === dontUseIdx) rows.push(paint(' ❯ Do not use the account (gỡ credential khỏi máy này)', C.red, C.bold));
  else rows.push(paint('   Do not use the account (gỡ credential — đăng xuất)', C.gray));
  if (selectedIndex === addIdx) rows.push(paint(' ❯ + Thêm tài khoản (mở trình duyệt đăng nhập Google)', C.cyan, C.bold));
  else rows.push(paint('   + Thêm tài khoản (mở trình duyệt đăng nhập Google)', C.gray));
  if (selectedIndex === quitIdx) rows.push(paint(' ❯ Thoát', C.cyan, C.bold));
  else rows.push(paint('   Thoát (Q)', C.gray));

  if (confirmRemove) {
    rows.push(paint(' ! Nhấn R lần nữa để xác nhận xóa profile đang chọn (chuyển vào .trash, có thể hoàn tác)', C.yellow));
  }

  clearMenu();
  process.stdout.write(rows.join('\n') + '\n');
  menuLines = rows.length;
}

async function refreshActiveEmail() {
  try {
    const current = await readBlob('gemini:antigravity');
    if (current && current.blobText) {
      const parsed = parseCredentialJson(current.blobText);
      if (parsed && parsed.accessToken) {
        const info = await fetchUserInfo(parsed.accessToken);
        if (info && info.email) { activeEmailSnapshot = info.email; return info.email; }
      }
      if (parsed && parsed.refreshToken) {
        const fresh = await refreshAccessToken(parsed.refreshToken);
        if (fresh && fresh.accessToken) {
          const info = await fetchUserInfo(fresh.accessToken);
          if (info && info.email) { activeEmailSnapshot = info.email; return info.email; }
        }
      }
    }
  } catch (e) {}
  const fallback = readEmailFromDir(GEMINI_DIR);
  activeEmailSnapshot = fallback || activeEmailSnapshot;
  return activeEmailSnapshot;
}

async function refreshServices() {
  try {
    servicesSnapshot = await getServicesStatus();
  } catch (e) {
    servicesSnapshot = [];
  }
  return servicesSnapshot;
}

async function doSwitch(acc) {
  busy = true;
  confirmRemove = false;
  confirmDontUse = false;
  clearMenu();
  console.log(paint(`Đang chuyển sang ${acc.email} …`, C.cyan));
  const res = await executeSwitch(acc.id, {});
  if (res.ok) {
    if (res.dryRun) {
      console.log(paint(`[DRY-RUN] Sẽ chuyển sang ${acc.email} — không ghi keyring/file, không restart language_server`, C.yellow, C.bold));
    } else {
      activeEmailSnapshot = acc.email;
      console.log(paint(`✓ Đã chuyển sang ${acc.email}${res.verified ? ' (đã xác minh qua GetUserStatus)' : ' (chưa xác minh — LS chưa phản hồi)'}`,
        C.green, C.bold));
      console.log(paint('→ Khởi động lại Antigravity để sử dụng tài khoản mới.', C.yellow, C.bold));
    }
  } else {
    console.log(paint(`✗ Thất bại: ${res.error || 'lỗi không rõ'}`, C.red));
  }
  // giữ busy = true để phím "quay lại danh sách" không rơi vào trình xử lý menu
}

async function doAddAccount() {
  busy = true;
  confirmRemove = false;
  clearMenu();
  console.log(paint('Đang mở trình duyệt để đăng nhập Google (OAuth PKCE) …', C.cyan));
  try {
    await startAuthFlow({ geminiDir: GEMINI_DIR, dryRun: DRY_RUN, onLog: addLog, openBrowser: true });
    let done = false;
    while (!done) {
      await new Promise(r => setTimeout(r, 2000));
      const st = getAuthStatus();
      if (st.status === 'ok') {
        if (DRY_RUN) console.log(paint(`[DRY-RUN] Đã xác thực ${st.email || 'tài khoản mới'} — không ghi file`, C.yellow, C.bold));
        else console.log(paint(`✓ Đã thêm ${st.email || 'tài khoản mới'}`, C.green, C.bold));
        done = true;
      } else if (st.status === 'error') {
        console.log(paint(`✗ ${st.error || 'Thêm tài khoản thất bại'}`, C.red));
        done = true;
      }
    }
  } catch (e) {
    console.log(paint(`✗ Lỗi: ${e.message}`, C.red));
  }
  busy = false;
}

// "Do not use the account": backup rồi GỠ credential khỏi máy — Antigravity đăng xuất
async function doDontUseAccount() {
  busy = true;
  clearMenu();
  try {
    console.log(paint('Backup tài khoản hiện tại (nếu có) …', C.cyan));
    await backupCurrentToProfile();
    if (DRY_RUN) {
      console.log(paint('[DRY-RUN] sẽ xóa credential gemini:antigravity khỏi Credential Manager', C.yellow));
    } else {
      await deleteCredential('gemini:antigravity');
      console.log(paint('✓ Đã gỡ credential khỏi máy — Antigravity sẽ đăng xuất sau khi khởi động lại.', C.yellow, C.bold));
    }
    addLog('Do not use the account · đã gỡ credential (backup an toàn trong profile)');
    await signalLanguageServer(await getAuthProcesses());
    activeEmailSnapshot = null;
    await refreshServices();
  } catch (e) {
    console.log(paint(`✗ Lỗi: ${e.message}`, C.red));
  }
  if (IS_TTY) {
    console.log(paint('(Nhấn phím bất kỳ để quay lại danh sách…)', C.dim));
    process.stdin.once('keypress', () => {
      busy = false;
      confirmDontUse = false;
      drawAntigravityMenu();
    });
  } else {
    busy = false;
    confirmDontUse = false;
  }
}

async function doRemove(acc) {
  busy = true;
  try {
    const trashBase = path.join(GEMINI_DIR, 'accounts', '.trash');
    fs.mkdirSync(trashBase, { recursive: true });
    const dir = resolveAccountDir(acc.id);
    if (!dir || !fs.existsSync(dir)) {
      console.log('Profile không tồn tại');
    } else if (DRY_RUN) {
      console.log('[DRY-RUN] sẽ chuyển profile vào .trash');
    } else {
      const stamp = new Date().toISOString().replace(/:/g, '-');
      const dest = path.join(trashBase, `${stamp}-${acc.id}`);
      fs.renameSync(dir, dest);
      addLog(`Đã xóa ${acc.email} · chuyển vào .trash (khôi phục thủ công nếu cần)`);
      console.log(paint(`Đã xóa ${acc.email} → .trash`, C.yellow));
    }
  } catch (e) {
    console.log(paint(`✗ Lỗi xóa: ${e.message}`, C.red));
  }
  busy = false;
}

// ---------- Claude (file-based: ~/.claude) ----------
function drawClaudeMenu() {
  if (!IS_TTY) return;
  const rows = [];
  const profiles = claude.profiles();
  const activeEmail = claude.activeEmail();
  const plan = claude.activePlan();

  rows.push(paint(' Claude Code — chuyển đổi tài khoản', C.bold, C.white));
  rows.push(paint(` Thư mục: ${claude.CLAUDE_DIR}`, C.dim));
  rows.push(paint(` Đang dùng: ${activeEmail || 'chưa đăng nhập'}${plan ? ' · ' + plan : ''}`, C.cyan));
  rows.push('');
  rows.push(paint(' ↑/↓ di chuyển · Enter = chuyển · C = chụp tài khoản đang đăng nhập · R = xóa · ESC = chọn sản phẩm · Q = thoát', C.dim));
  rows.push('');
  rows.push(paint(' Mẹo thêm tài khoản: chạy "claude" rồi gõ /login với tài khoản muốn thêm, sau đó chọn Capture.', C.dim));
  rows.push('');

  profiles.forEach((p, i) => {
    const selected = i === claudeIndex;
    const isActive = activeEmail && p.email.toLowerCase() === activeEmail.toLowerCase();
    const prefix = selected ? paint(' ❯ ', C.cyan) : '   ';
    const dot = paint('●', isActive ? C.green : C.gray);
    const email = isActive ? paint(p.email, C.green) : p.email;
    const tag = isActive ? paint(' ← đang dùng', C.dim) : '';
    rows.push(`${prefix}${dot} ${email}${tag}`);
  });

  rows.push(paint(' ────────────────────────────────────────────', C.dim));
  const captureIdx = profiles.length;
  const addIdx = profiles.length + 1;
  const backIdx = profiles.length + 2;
  const quitIdx = profiles.length + 3;
  if (claudeIndex === captureIdx) rows.push(paint(' ❯ Capture tài khoản đang đăng nhập', C.cyan, C.bold));
  else rows.push(paint('   Capture tài khoản đang đăng nhập', C.gray));
  if (claudeIndex === addIdx) rows.push(paint(' ❯ + Thêm tài khoản (đăng nhập qua claude /login)', C.cyan, C.bold));
  else rows.push(paint('   + Thêm tài khoản (đăng nhập qua claude /login)', C.gray));
  if (claudeIndex === backIdx) rows.push(paint(' ❯ ← Chọn sản phẩm', C.cyan, C.bold));
  else rows.push(paint('   ← Chọn sản phẩm', C.gray));
  if (claudeIndex === quitIdx) rows.push(paint(' ❯ Thoát', C.cyan, C.bold));
  else rows.push(paint('   Thoát (Q)', C.gray));

  if (claudeNote) rows.push(paint(' ' + claudeNote, C.dim));

  clearMenu();
  process.stdout.write(rows.join('\n') + '\n');
  menuLines = rows.length;
}

// Thêm tài khoản Claude: hướng dẫn đăng nhập native (claude /login) rồi tự capture
async function doClaudeAdd() {
  busy = true;
  clearMenu();
  console.log(paint('THÊM TÀI KHOẢN CLAUDE', C.bold, C.white));
  console.log(' 1) Mở một cửa sổ terminal mới và chạy lệnh: claude');
  console.log(' 2) Trong phiên claude, gõ: /login — rồi đăng nhập Google bằng tài khoản muốn thêm');
  console.log(' 3) Đăng nhập xong, đóng phiên đó và bấm phím bất kỳ ở đây — app sẽ tự Capture');
  console.log(paint('(Nhấn phím bất kỳ khi đã đăng nhập xong — sẽ tự Capture tài khoản mới…)', C.dim));
  await new Promise(resolve => process.stdin.once('keypress', resolve));
  const res = claude.captureCurrent();
  if (res.ok) {
    claudeNote = res.dryRun ? `[DRY-RUN] Sẽ capture ${res.email}` : `Đã thêm ${res.email}`;
    if (res.dryRun) console.log(paint(`[DRY-RUN] Sẽ capture ${res.email} — không ghi file`, C.yellow));
    else console.log(paint(`✓ Đã thêm ${res.email} → danh sách`, C.green, C.bold));
  } else {
    console.log(paint(`✗ ${res.error || 'Capture thất bại'}`, C.red));
  }
  busy = false;
  drawClaudeMenu();
}

async function doClaudeCapture() {
  busy = true;
  clearMenu();
  const res = claude.captureCurrent();
  if (res.ok) {
    claudeNote = res.dryRun ? `[DRY-RUN] Sẽ capture ${res.email}` : `Đã capture ${res.email}`;
    if (res.dryRun) console.log(paint(`[DRY-RUN] Sẽ capture ${res.email} — không ghi file`, C.yellow));
    else console.log(paint(`✓ Đã capture ${res.email} → profile Claude`, C.green, C.bold));
  } else {
    claudeNote = res.error || null;
    console.log(paint(`✗ ${res.error || 'Capture thất bại'}`, C.red));
  }
  busy = false;
  drawClaudeMenu();
}

async function doClaudeSwitch(profile) {
  busy = true;
  clearMenu();
  console.log(paint(`Đang chuyển Claude sang ${profile.email} …`, C.cyan));
  const res = claude.switchToProfile(profile.id);
  if (res.ok) {
    if (res.dryRun) {
      claudeNote = `[DRY-RUN] Sẽ chuyển Claude sang ${res.email}`;
      console.log(paint(`[DRY-RUN] Sẽ chuyển Claude sang ${res.email} — không ghi file.`, C.yellow, C.bold));
    } else {
      claudeNote = `Đã chuyển Claude sang ${res.email}`;
      console.log(paint(`✓ Claude đang dùng ${res.email} — khởi động lại phiên "claude" để nhận tài khoản.`, C.green, C.bold));
    }
  } else {
    console.log(paint(`✗ ${res.error || 'Switch thất bại'}`, C.red));
  }
  busy = false;
  drawClaudeMenu();
}

async function doClaudeRemove(profile) {
  busy = true;
  const res = claude.removeProfile(profile.id);
  if (res.ok) {
    if (res.dryRun) {
      claudeNote = `[DRY-RUN] Sẽ xóa ${profile.email}`;
      console.log(paint(`[DRY-RUN] Sẽ xóa ${profile.email} → ${res.trashedTo}`, C.yellow));
    } else {
      claudeNote = `Đã xóa ${profile.email} (vào .trash của Claude)`;
      console.log(paint(`Đã xóa ${profile.email} → .trash`, C.yellow));
    }
  } else {
    console.log(paint(`✗ ${res.error || 'Xóa thất bại'}`, C.red));
  }
  busy = false;
  drawClaudeMenu();
}

// ---------- Product chooser ----------
function drawProductChooser() {
  if (!IS_TTY) return;
  const rows = [];
  rows.push(paint(' multi-native — chọn sản phẩm', C.bold, C.white));
  rows.push('');
  rows.push(paint(' ↑/↓ di chuyển · Enter = chọn · Q = thoát', C.dim));
  rows.push('');
  const items = [
    { name: 'Antigravity (Google) — đa tài khoản keyring', key: 'antigravity' },
    { name: 'Claude Code (Anthropic) — đa tài khoản file', key: 'claude' }
  ];
  items.forEach((it, i) => {
    const selected = i === productIndex;
    const prefix = selected ? paint(' ❯ ', C.cyan) : '   ';
    rows.push(selected ? `${prefix}${paint(it.name, C.white, C.bold)}` : `${prefix}${paint(it.name, C.gray)}`);
  });
  clearMenu();
  process.stdout.write(rows.join('\n') + '\n');
  menuLines = rows.length;
}

// ---------- Vòng tương tác ----------
async function interactive(startMode = 'chooser') {
  mode = startMode;
  productIndex = startMode === 'claude' ? 1 : 0;
  if (mode === 'chooser') {
    drawProductChooser();
  } else if (mode === 'antigravity') {
    await refreshActiveEmail();
    await refreshServices();
    drawAntigravityMenu();
  } else {
    drawClaudeMenu();
  }

  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();

  const quitApp = () => { clearMenu(); console.log('Tạm biệt.'); process.exit(0); };
  const backToChooser = () => { mode = 'chooser'; drawProductChooser(); };

  process.stdin.on('keypress', (str, key) => {
    if (busy) return;
    if (!key) return;
    if (key.ctrl && key.name === 'c') { clearMenu(); console.log('Tạm biệt.'); process.exit(0); }

    if (mode === 'chooser') {
      if (key.name === 'up') { productIndex = Math.max(0, productIndex - 1); drawProductChooser(); return; }
      if (key.name === 'down') { productIndex = Math.min(1, productIndex + 1); drawProductChooser(); return; }
      if (key.name === 'return' || key.name === 'enter') {
        mode = productIndex === 0 ? 'antigravity' : 'claude';
        selectedIndex = 0; claudeIndex = 0;
        if (mode === 'antigravity') {
          refreshActiveEmail().then(refreshServices).then(drawAntigravityMenu);
        } else {
          drawClaudeMenu();
        }
        return;
      }
      if (key.name === 'q') quitApp();
      return;
    }

    if (key.name === 'escape') {
      mode = 'chooser';
      drawProductChooser();
      return;
    }
    if (key.name === 'q') { quitApp(); return; }

    if (mode === 'antigravity') {
      const accounts = scanAccountsFromDisk();
      const maxIdx = accounts.length + 2; // dont-use + add + quit
      if (key.name === 'up') {
        confirmRemove = false; confirmDontUse = false;
        selectedIndex = Math.max(0, selectedIndex - 1);
        drawAntigravityMenu(); return;
      }
      if (key.name === 'down') {
        confirmRemove = false; confirmDontUse = false;
        selectedIndex = Math.min(maxIdx, selectedIndex + 1);
        drawAntigravityMenu(); return;
      }
      if (key.name === 'r' && !key.ctrl) {
        if (selectedIndex < accounts.length) {
          if (confirmRemove) {
            confirmRemove = false;
            doRemove(accounts[selectedIndex]).then(() => {
              selectedIndex = Math.min(selectedIndex, Math.max(0, accounts.length - 1));
              refreshServices().then(drawAntigravityMenu);
            });
          } else { confirmRemove = true; drawAntigravityMenu(); }
        }
        return;
      }
      if (key.name === 'return' || key.name === 'enter') {
        const n = accounts.length;
        if (selectedIndex < n) {
          doSwitch(accounts[selectedIndex]).then(async () => {
            await refreshActiveEmail();
            await refreshServices();
            console.log(paint('(Nhấn phím bất kỳ để quay lại danh sách…)', C.dim));
            process.stdin.once('keypress', () => {
              busy = false;
              confirmRemove = false; confirmDontUse = false;
              drawAntigravityMenu();
            });
          });
        } else if (selectedIndex === n) {
          if (confirmDontUse) { confirmDontUse = false; doDontUseAccount(); }
          else { confirmDontUse = true; drawAntigravityMenu(); }
        } else if (selectedIndex === n + 1) {
          doAddAccount().then(async () => { await refreshActiveEmail(); await refreshServices(); drawAntigravityMenu(); });
        } else {
          quitApp();
        }
        return;
      }
      if (key.name === 'a' && !key.ctrl) {
        doAddAccount().then(async () => { await refreshActiveEmail(); await refreshServices(); drawAntigravityMenu(); });
        return;
      }
      if (key.name === 'd' && !key.ctrl) {
        selectedIndex = accounts.length;
        confirmDontUse = true;
        drawAntigravityMenu();
        return;
      }
      return;
    }

    if (mode === 'claude') {
      const profiles = claude.profiles();
      const maxIdx = profiles.length + 3; // capture + add + back + quit
      if (key.name === 'up') { claudeIndex = Math.max(0, claudeIndex - 1); drawClaudeMenu(); return; }
      if (key.name === 'down') { claudeIndex = Math.min(maxIdx, claudeIndex + 1); drawClaudeMenu(); return; }
      if (key.name === 'c' && !key.ctrl) { doClaudeCapture(); return; }
      if (key.name === 'r' && !key.ctrl) {
        if (claudeIndex < profiles.length) doClaudeRemove(profiles[claudeIndex]);
        return;
      }
      if (key.name === 'return' || key.name === 'enter') {
        if (claudeIndex < profiles.length) { doClaudeSwitch(profiles[claudeIndex]); return; }
        if (claudeIndex === profiles.length) { doClaudeCapture(); return; }
        if (claudeIndex === profiles.length + 1) { doClaudeAdd(); return; }
        if (claudeIndex === profiles.length + 2) { backToChooser(); return; }
        if (claudeIndex === profiles.length + 3) { quitApp(); return; }
      }
      return;
    }
  });
}

// ==================== Lệnh CLI ====================
async function cmdAntigravityList() {
  const accounts = scanAccountsFromDisk();
  const email = await refreshActiveEmail();
  for (const acc of accounts) {
    const mark = email && acc.email.toLowerCase() === email.toLowerCase() ? '*' : ' ';
    console.log(`${mark} ${acc.email}`);
  }
  if (!accounts.length) console.log('(trống — dùng "multi-native add" để thêm)');
}

async function cmdAntigravityStatus() {
  const accounts = scanAccountsFromDisk();
  const email = await refreshActiveEmail();
  const svc = await refreshServices();
  console.log('[Antigravity]');
  console.log('Đang dùng :', email || '(không rõ)');
  console.log('Tài khoản :', accounts.map(a => a.email).join(', ') || '(trống)');
  for (const s of svc) console.log('Dịch vụ   :', `${s.name} pid ${s.pid} · cổng ${s.ports.join('/')} ${s.active ? '(active)' : ''}`);
}

async function cmdAntigravitySwitch(target) {
  const accounts = scanAccountsFromDisk();
  const acc = accounts.find(a => a.id === target || a.email.toLowerCase() === String(target).toLowerCase());
  if (!acc) {
    console.error(`Không tìm thấy tài khoản: ${target}`);
    process.exit(1);
  }
  const res = await executeSwitch(acc.id, {});
  if (res.ok) {
    if (res.dryRun) {
      console.log(`[DRY-RUN] Sẽ chuyển sang ${acc.email} — không ghi keyring/file, không restart language_server`);
    } else {
      console.log(`✓ Đã chuyển sang ${acc.email}${res.verified ? ' (verified)' : ''}`);
      console.log('→ Khởi động lại Antigravity để sử dụng tài khoản mới.');
    }
  } else {
    console.error(`✗ ${res.error || 'Thất bại'}`);
    process.exit(1);
  }
}

async function cmdAntigravityAdd() {
  console.log('Đang mở trình duyệt để đăng nhập Google…');
  await startAuthFlow({ geminiDir: GEMINI_DIR, dryRun: DRY_RUN, onLog: addLog, openBrowser: true });
  while (true) {
    await new Promise(r => setTimeout(r, 2000));
    const st = getAuthStatus();
    if (st.status === 'ok') {
      if (DRY_RUN) console.log(`[DRY-RUN] Đã xác thực ${st.email || 'tài khoản mới'} — không ghi file`);
      else console.log(`✓ Đã thêm ${st.email || 'tài khoản mới'}`);
      break;
    }
    if (st.status === 'error') { console.error(`✗ ${st.error || 'Thất bại'}`); process.exit(1); }
  }
}

async function cmdAntigravityRemove(target) {
  const accounts = scanAccountsFromDisk();
  const acc = accounts.find(a => a.id === target || a.email.toLowerCase() === String(target).toLowerCase());
  if (!acc) { console.error('Không tìm thấy tài khoản'); process.exit(1); }
  await doRemove(acc);
}

async function cmdClaudeList() {
  const profiles = claude.profiles();
  const email = claude.activeEmail();
  for (const p of profiles) {
    const mark = email && p.email.toLowerCase() === email.toLowerCase() ? '*' : ' ';
    console.log(`${mark} ${p.email}${p.plan ? ' · ' + p.plan : ''}`);
  }
  if (!profiles.length) console.log('(trống — đăng nhập Claude rồi dùng "multi-native claude capture")');
  console.log('Đang dùng :', email || '(không rõ)');
}

async function cmdClaudeStatus() {
  const email = claude.activeEmail();
  const plan = claude.activePlan();
  console.log('[Claude]');
  console.log('Đang dùng :', email || '(chưa đăng nhập)');
  console.log('Gói       :', plan || '—');
  const profiles = claude.profiles();
  console.log('Profiles  :', profiles.map(p => p.email).join(', ') || '(trống)');
}

async function cmdClaudeCapture() {
  const res = claude.captureCurrent();
  if (res.ok) {
    if (res.dryRun) console.log(`[DRY-RUN] Sẽ capture ${res.email} → ~/.claude/accounts/${res.id}/`);
    else console.log(`✓ Đã capture ${res.email} → ~/.claude/accounts/${res.id}/`);
  } else { console.error(`✗ ${res.error || 'Capture thất bại'}`); process.exit(1); }
}

async function cmdClaudeSwitch(target) {
  const profiles = claude.profiles();
  const p = profiles.find(x => x.id === target || x.email.toLowerCase() === String(target).toLowerCase());
  if (!p) { console.error(`Không tìm thấy profile: ${target}`); process.exit(1); }
  const res = claude.switchToProfile(p.id);
  if (res.ok) {
    if (res.dryRun) console.log(`[DRY-RUN] Sẽ chuyển Claude sang ${res.email} — không ghi file`);
    else console.log(`✓ Claude đang dùng ${res.email} — khởi động lại phiên "claude" để nhận tài khoản.`);
  } else {
    console.error(`✗ ${res.error || 'Thất bại'}`);
    process.exit(1);
  }
}

async function cmdClaudeRemove(target) {
  const profiles = claude.profiles();
  const p = profiles.find(x => x.id === target || x.email.toLowerCase() === String(target).toLowerCase());
  if (!p) { console.error('Không tìm thấy profile'); process.exit(1); }
  const res = claude.removeProfile(p.id);
  if (res.ok) {
    if (res.dryRun) console.log(`[DRY-RUN] Sẽ xóa ${p.email} → ${res.trashedTo}`);
    else console.log(`Đã xóa ${p.email} → ${res.trashedTo}`);
  } else { console.error(`✗ ${res.error}`); process.exit(1); }
}

function printHelp() {
  console.log(`
multi-native v${VERSION} — quản lý đa tài khoản Antigravity + Claude

Cách dùng:
  multi-native                       Mở giao diện chọn sản phẩm (Antigravity / Claude)
  multi-native antigravity           Quản lý tài khoản Antigravity (TUI)
  multi-native antigravity list      In danh sách tài khoản Antigravity
  multi-native antigravity switch <email>   Chuyển tài khoản
  multi-native antigravity add       Thêm tài khoản (trình duyệt)
  multi-native antigravity remove <email>   Xóa profile (vào .trash)
  multi-native antigravity logout    Gỡ credential (đăng xuất)
  multi-native antigravity status    Trạng thái Antigravity
  multi-native claude                Quản lý tài khoản Claude (TUI)
  multi-native claude list           Danh sách profile Claude
  multi-native claude capture        Chụp tài khoản Claude đang đăng nhập
  multi-native claude switch <email> Chuyển tài khoản Claude
  multi-native claude remove <email> Xóa profile Claude
  multi-native claude status         Trạng thái Claude
  multi-native status                Trạng thái Antigravity + Claude
  multi-native help                  In trợ giúp này
  multi-native --version             In phiên bản

Alias Antigravity: ls = list, use = switch, login = add, rm = remove.
`);
}

// ==================== Điều phối lệnh ====================
async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(VERSION);
    return;
  }
  let product = null;
  if (argv[0] === 'antigravity' || argv[0] === 'claude') product = argv.shift();
  const cmd = argv[0] || '';

  if (product === 'claude') {
    switch (cmd) {
      case '': case 'tui':
        if (!IS_TTY) { await cmdClaudeStatus(); break; }
        await interactive('claude'); break;
      case 'list': await cmdClaudeList(); break;
      case 'capture': await cmdClaudeCapture(); break;
      case 'switch': await cmdClaudeSwitch(argv[1]); break;
      case 'remove': await cmdClaudeRemove(argv[1]); break;
      case 'status': await cmdClaudeStatus(); break;
      default: console.error(`Lệnh claude không rõ: ${cmd}`); process.exit(1);
    }
    return;
  }

  switch (cmd) {
    case '': case 'tui':
      if (!IS_TTY) { printHelp(); break; }
      await interactive(product === 'antigravity' ? 'antigravity' : 'chooser'); break;
    case 'list': case 'ls': await cmdAntigravityList(); break;
    case 'switch': case 'use': await cmdAntigravitySwitch(argv[1]); break;
    case 'add': case 'login': await cmdAntigravityAdd(); break;
    case 'remove': case 'rm': await cmdAntigravityRemove(argv[1]); break;
    case 'logout': await doDontUseAccount(); break;
    case 'status': await cmdAntigravityStatus(); await cmdClaudeStatus(); break;
    case 'help': case '--help': case '-h': printHelp(); break;
    default:
      console.error(`Lệnh không rõ: ${cmd} (xem "multi-native help")`);
      process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
