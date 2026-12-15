// lib/claude.js — quản lý tài khoản Claude Code (file-based: ~/.claude)
// Khác Antigravity (keyring): Claude lưu OAuth trong ~/.claude/.credentials.json
// (claudeAiOauth) và định danh trong ~/.claude.json (oauthAccount).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const ACCOUNTS_DIR = path.join(CLAUDE_DIR, 'accounts');
const TRASH_DIR = path.join(ACCOUNTS_DIR, '.trash');
const CRED_FILE = path.join(CLAUDE_DIR, '.credentials.json');
const CONFIG_FILE = path.join(os.homedir(), '.claude.json'); // .claude.json nằm ở HOME

let lastNote = null;

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (e) { return null; }
}

function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.tmp-${path.basename(file)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  try { fs.renameSync(tmp, file); } catch (e) { fs.copyFileSync(tmp, file); try { fs.unlinkSync(tmp); } catch (e2) {} }
}

function readCredentials() { return readJsonSafe(CRED_FILE) || {}; }
function readConfig() { return readJsonSafe(CONFIG_FILE) || {}; }

// Email đang đăng nhập Claude (từ oauthAccount trong .claude.json)
function activeEmail() {
  const oa = readConfig().oauthAccount;
  return (oa && oa.emailAddress) ? oa.emailAddress : null;
}

function activePlan() {
  const oa = readConfig().oauthAccount;
  return (oa && oa.organizationType) ? oa.organizationType : null;
}

// Danh sách profile Claude đã lưu
function profiles() {
  if (!fs.existsSync(ACCOUNTS_DIR)) return [];
  const out = [];
  for (const entry of fs.readdirSync(ACCOUNTS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const meta = readJsonSafe(path.join(ACCOUNTS_DIR, entry.name, 'account.json'));
    const email = meta ? (meta.emailAddress || meta.email) : null;
    if (!meta || !email) continue;
    out.push({
      id: entry.name,
      email,
      accountType: meta.account_type || null,
      plan: meta.organizationType || null,
      dir: path.join(ACCOUNTS_DIR, entry.name),
      capturedAt: meta.captured_at || null
    });
  }
  return out;
}

// Chụp tài khoản Claude đang đăng nhập trên máy vào profile (không đụng keyring Antigravity)
function captureCurrent() {
  const creds = readCredentials();
  const oauth = creds.claudeAiOauth || null;
  const config = readConfig();
  const oa = config.oauthAccount || null;
  if (!oauth || !oauth.refreshToken) {
    return { ok: false, error: 'Chưa có claudeAiOauth — hãy đăng nhập Claude trước (chạy "claude" rồi /login).' };
  }
  if (!oa || !oa.emailAddress) {
    return { ok: false, error: 'Không xác định được email từ .claude.json' };
  }
  const email = oa.emailAddress;
  const slug = String(email).toLowerCase().replace(/[^a-z0-9@._-]/g, '-');
  if (process.env.DRY_RUN === '1') {
    return { ok: true, dryRun: true, id: slug, email };
  }
  const dir = path.join(ACCOUNTS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, 'claude_oauth.json'), oauth);
  const accountMeta = { ...oa, captured_at: Date.now() };
  writeJsonAtomic(path.join(dir, 'account.json'), accountMeta);
  return { ok: true, id: slug, email };
}

// Khôi phục profile vào máy: ghi claudeAiOauth vào .credentials.json (giữ mcpOAuth),
// cập nhật oauthAccount trong .claude.json (giữ nguyên mọi config khác)
function switchToProfile(id) {
  const dir = path.join(ACCOUNTS_DIR, id);
  const oauth = readJsonSafe(path.join(dir, 'claude_oauth.json'));
  if (!oauth || !oauth.refreshToken) {
    return { ok: false, error: 'Profile không chứa claude_oauth.json hợp lệ' };
  }
  const accountJson = readJsonSafe(path.join(dir, 'account.json')) || {};
  const email = accountJson.emailAddress || accountJson.email || id;

  if (process.env.DRY_RUN === '1') {
    return { ok: true, dryRun: true, email };
  }

  // Backup tài khoản hiện tại vào profile của nó (nếu xác định được email)
  const cur = readCredentials();
  const curOauth = cur.claudeAiOauth || null;
  const curConfig = readConfig();
  const curOa = curConfig.oauthAccount || null;
  if (curOauth && curOauth.refreshToken && curOa && curOa.emailAddress) {
    const curSlug = sanitizeSlug(curOa.emailAddress);
    const curDir = path.join(ACCOUNTS_DIR, curSlug);
    if (curSlug !== id) {
      fs.mkdirSync(curDir, { recursive: true });
      writeJsonAtomic(path.join(curDir, 'claude_oauth.json'), curOauth);
      writeJsonAtomic(path.join(curDir, 'account.json'), { ...curOa, captured_at: Date.now() });
    }
  }

  const newCreds = { ...cur, claudeAiOauth: oauth };
  writeJsonAtomic(CRED_FILE, newCreds);

  const config = readConfig();
  config.oauthAccount = { ...accountJson };
  delete config.oauthAccount.captured_at;
  writeJsonAtomic(CONFIG_FILE, config);

  return { ok: true, email };
}

// Xóa profile → .trash
function removeProfile(id) {
  const dir = path.join(ACCOUNTS_DIR, id);
  if (!fs.existsSync(dir)) return { ok: false, error: 'Profile không tồn tại' };
  const stamp = new Date().toISOString().replace(/:/g, '-');
  const dest = path.join(TRASH_DIR, `${stamp}-${id}`);
  if (process.env.DRY_RUN === '1') {
    return { ok: true, dryRun: true, trashedTo: dest };
  }
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  fs.renameSync(dir, dest);
  return { ok: true, trashedTo: dest };
}

function sanitizeSlug(email) {
  if (!email || typeof email !== 'string') return 'unknown';
  let s = email.toLowerCase().replace(/[^a-z0-9@._-]/g, '-').replace(/-+/g, '-');
  s = s.replace(/^\.+|\.+$/g, '');
  return s || 'unknown';
}

module.exports = {
  CLAUDE_DIR,
  ACCOUNTS_DIR,
  activeEmail,
  activePlan,
  profiles,
  captureCurrent,
  switchToProfile,
  removeProfile,
  setLastNote(n) { lastNote = n; },
  get lastNote() { return lastNote; }
};
