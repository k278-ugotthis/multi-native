// lib/services.js — dò tiến trình + cổng Connect RPC của agy.exe / language_server
// ("check detect refresh port: agy, language_server")
// - agy.exe: server nội bộ, HTTPS self-signed hoặc HTTP, KHÔNG cần CSRF
// - language_server*: HTTP/HTTPS, cần header x-codeium-csrf-token (từ --csrf_token trong cmdline)
// - Chuẩn gọi: Connect Protocol — POST /exa.language_server_pb.LanguageServerService/<RPC>

const http = require('node:http');
const https = require('node:https');
const child_process = require('node:child_process');

const RPC_BASE = '/exa.language_server_pb.LanguageServerService/';
const RPC_UA = `antigravity/1.1.25 ${
  (process.platform === 'win32' ? 'windows' : process.platform)}/${process.arch === 'x64' ? 'amd64' : process.arch}`;
const RPC_BODY = { metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } };

function parseCsvLine(line) {
  const parts = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      inQuotes = !inQuotes;
    } else if (c === ',' && !inQuotes) {
      parts.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  parts.push(cur);
  return parts.map(p => p.trim());
}

function getProcessCommandLine(pid) {
  return new Promise((resolve) => {
    child_process.execFile('powershell.exe',
      ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" | Select-Object -ExpandProperty CommandLine`],
      { windowsHide: true, maxBuffer: 512 * 1024 },
      (err, stdout) => resolve(err ? null : (stdout || '').trim() || null));
  });
}

function getListeningPorts(pid) {
  return new Promise((resolve) => {
    child_process.execFile('netstat.exe', ['-ano'], { windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const ports = new Set();
      for (const line of stdout.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 5 && cols[0] === 'TCP' && cols[3] === 'LISTENING' && cols[4] === String(pid)) {
          const local = cols[1] || '';
          if (local.startsWith('127.0.0.1:')) ports.add(parseInt(local.split(':')[1], 10));
        }
      }
      resolve([...ports].filter(p => p > 0));
    });
  });
}

// Tiến trình phục vụ auth RPC: language_server* (kind 'ls') và agy.exe/agy (kind 'agy')
function getAuthProcesses() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      child_process.execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const procs = [];
        for (const line of stdout.split(/\r?\n/)) {
          if (!line || line.startsWith('INFO:')) continue;
          const parts = parseCsvLine(line);
          if (parts.length >= 2) {
            const name = (parts[0] || '').toLowerCase();
            const pid = parseInt(parts[1], 10);
            if (isNaN(pid) || pid <= 0) continue;
            if (name.startsWith('language_server')) procs.push({ pid, name: parts[0], kind: 'ls' });
            else if (name === 'agy.exe' || name === 'agy') procs.push({ pid, name: parts[0], kind: 'agy' });
          }
        }
        resolve(procs);
      });
    } else {
      child_process.execFile('pgrep', ['-f', 'language_server|agy.exe|/agy( |$)'], (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const procs = stdout.split(/\r?\n/).map(s => parseInt(s.trim(), 10))
          .filter(pid => !isNaN(pid) && pid > 0 && pid !== process.pid)
          .map(pid => ({ pid, name: 'agy', kind: 'agy' }));
        resolve(procs);
      });
    }
  });
}

// Gọi Connect RPC: endpoint = {scheme:'http'|'https', port, csrf?} — https chấp nhận self-signed
function rpcCall(endpoint, rpc, body = RPC_BODY) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'User-Agent': RPC_UA,
      'Content-Length': Buffer.byteLength(data)
    };
    if (endpoint.csrf) headers['x-codeium-csrf-token'] = endpoint.csrf;
    const mod = endpoint.scheme === 'https' ? https : http;
    const req = mod.request({
      host: '127.0.0.1',
      port: endpoint.port,
      path: RPC_BASE + rpc,
      method: 'POST',
      headers,
      rejectUnauthorized: false,
      timeout: 5000
    }, (res) => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        try { resolve(JSON.parse(buf)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(data);
    req.end();
  });
}

// Cache endpoint hợp lệ 60s: {scheme, port, csrf, kind, pid}
let endpointCache = { endpoint: null, at: 0 };

function invalidateRpcCache() {
  endpointCache = { endpoint: null, at: 0 };
}

// Dò endpoint: với mỗi tiến trình auth, thử HTTPS rồi HTTP trên từng cổng.
// Endpoint hợp lệ = GetUserStatus trả 200 có userStatus.
async function discoverRpcEndpoints() {
  if (endpointCache.endpoint && Date.now() - endpointCache.at < 60 * 1000) {
    return endpointCache.endpoint;
  }
  const procs = await getAuthProcesses();
  for (const proc of procs) {
    const ports = await getListeningPorts(proc.pid);
    let csrf = null;
    if (proc.kind === 'ls') {
      const cmdline = await getProcessCommandLine(proc.pid);
      const m = cmdline && cmdline.match(/--csrf_token\s+([0-9a-f-]{8,64})/i);
      csrf = m ? m[1] : null;
    }
    for (const port of ports) {
      for (const scheme of ['https', 'http']) {
        const endpoint = { scheme, port, csrf: proc.kind === 'ls' ? csrf : null, kind: proc.kind, pid: proc.pid, name: proc.name };
        const st = await rpcCall(endpoint, 'GetUserStatus');
        if (st && st.userStatus) {
          endpointCache = { endpoint, at: Date.now() };
          return endpoint;
        }
      }
    }
  }
  return null;
}

// Trạng thái dịch vụ cho UI: tiến trình + cổng + endpoint nào đang active
async function getServicesStatus() {
  const procs = await getAuthProcesses();
  const ep = (await discoverRpcEndpoints()) || endpointCache.endpoint;
  const out = [];
  for (const proc of procs) {
    const ports = await getListeningPorts(proc.pid);
    out.push({
      pid: proc.pid,
      name: proc.name,
      kind: proc.kind,
      ports,
      active: !!(ep && ep.pid === proc.pid && ep.port)
    });
  }
  return out;
}

module.exports = {
  parseCsvLine,
  getProcessCommandLine,
  getListeningPorts,
  getAuthProcesses,
  rpcCall,
  discoverRpcEndpoints,
  invalidateRpcCache,
  getServicesStatus
};
