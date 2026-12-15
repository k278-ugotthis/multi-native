const { execFile } = require('node:child_process');

const VALID_IDENTIFIER_REGEX = /^[A-Za-z0-9:@_.-]+$/;

const PS_CRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
$sig = @"
using System;
using System.Runtime.InteropServices;
public class CredMan {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags;
    public int Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist;
    public int AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string target, int type, int reserved, out IntPtr credPtr);
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredWrite([In] ref CREDENTIAL credential, [In] uint flags);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr cred);
}
"@
Add-Type -TypeDefinition $sig

if ($env:AGY_ACTION -eq 'READ') {
  $ptr = [IntPtr]::Zero
  if (-not [CredMan]::CredRead($env:AGY_TARGET, 1, 0, [ref]$ptr)) {
    Write-Output 'NOT_FOUND'
    exit 0
  }
  try {
    $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][CredMan+CREDENTIAL])
    $bytes = New-Object byte[] $cred.CredentialBlobSize
    if ($cred.CredentialBlobSize -gt 0) {
      [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
    }
    Write-Output ("USER=" + $cred.UserName)
    Write-Output ("SIZE=" + $cred.CredentialBlobSize)
    Write-Output ("BLOB_B64=" + [System.Convert]::ToBase64String($bytes))
  } finally {
    [CredMan]::CredFree($ptr)
  }
} elseif ($env:AGY_ACTION -eq 'WRITE') {
  $bytes = [System.Convert]::FromBase64String($env:AGY_BLOB_B64)
  $blobPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
  try {
    if ($bytes.Length -gt 0) {
      [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blobPtr, $bytes.Length)
    }
    $cred = New-Object CredMan+CREDENTIAL
    $cred.Flags = 0
    $cred.Type = 1
    $cred.TargetName = $env:AGY_TARGET
    $cred.Comment = $null
    $cred.CredentialBlobSize = $bytes.Length
    $cred.CredentialBlob = $blobPtr
    $cred.Persist = 2
    $cred.AttributeCount = 0
    $cred.Attributes = [IntPtr]::Zero
    $cred.TargetAlias = $null
    $cred.UserName = $env:AGY_USER

    $res = [CredMan]::CredWrite([ref]$cred, 0)
    if (-not $res) {
      $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
      Write-Error ("CredWrite failed: " + $err)
      exit 1
    }
    Write-Output 'OK'
  } finally {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($blobPtr)
  }
}
`;

function decodeCredBlob(buf) {
  if (!buf || buf.length === 0) return '';
  let text = buf.toString('utf8');
  if (text.includes('\u0000')) {
    text = buf.toString('utf16le').replace(/\u0000/g, '');
  }
  return text;
}

/**
 * Reads a generic credential from Windows Credential Manager.
 * @param {string} target - Credential target name (default: 'gemini:antigravity')
 * @returns {Promise<{userName: string|null, blobBytes: Buffer, blobText: string}|null>}
 */
function readBlob(target = 'gemini:antigravity') {
  if (process.platform !== 'win32') return Promise.resolve(null);
  if (!VALID_IDENTIFIER_REGEX.test(target)) return Promise.resolve(null);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), 15000);
    execFile('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', PS_CRED_SCRIPT],
      {
        env: { ...process.env, AGY_ACTION: 'READ', AGY_TARGET: target },
        windowsHide: true,
        maxBuffer: 1024 * 1024
      },
      (err, stdout, stderr) => {
        clearTimeout(timer);
        if (err || !stdout || stdout.includes('NOT_FOUND')) {
          return resolve(null);
        }
        const user = (stdout.match(/^USER=(.*)$/m) || [])[1];
        const b64 = (stdout.match(/^BLOB_B64=(.*)$/m) || [])[1];
        if (!b64) return resolve(null);
        const blobBytes = Buffer.from(b64.trim(), 'base64');
        resolve({
          userName: (user || '').trim() || null,
          blobBytes,
          blobText: decodeCredBlob(blobBytes)
        });
      }
    );
  });
}

/**
 * Writes a generic credential to Windows Credential Manager.
 * @param {string} target - Credential target name
 * @param {string} userName - Credential user name
 * @param {Buffer|string} bytes - Credential payload bytes or UTF-8 string
 * @returns {Promise<boolean>}
 */
function writeBlob(target = 'gemini:antigravity', userName = 'antigravity', bytes) {
  if (process.env.DRY_RUN === '1') {
    throw new Error('DRY_RUN is enabled - writeBlob blocked');
  }
  if (process.platform !== 'win32') {
    throw new Error('Credential Manager write is only supported on Windows');
  }
  if (!VALID_IDENTIFIER_REGEX.test(target)) {
    throw new Error(`Invalid target name: ${target}`);
  }
  if (!VALID_IDENTIFIER_REGEX.test(userName)) {
    throw new Error(`Invalid user name: ${userName}`);
  }
  if (!bytes) {
    throw new Error('bytes cannot be empty');
  }

  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CredWrite timed out')), 15000);
    execFile('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', PS_CRED_SCRIPT],
      {
        env: {
          ...process.env,
          AGY_ACTION: 'WRITE',
          AGY_TARGET: target,
          AGY_USER: userName,
          AGY_BLOB_B64: buf.toString('base64')
        },
        windowsHide: true,
        maxBuffer: 1024 * 1024
      },
      (err, stdout, stderr) => {
        clearTimeout(timer);
        if (err) {
          return reject(new Error(`CredWrite failed: ${stderr || err.message}`));
        }
        if (stdout && stdout.trim().includes('OK')) {
          return resolve(true);
        }
        reject(new Error(`CredWrite unexpected output: ${stdout}`));
      }
    );
  });
}

// Xóa hẳn credential khỏi Credential Manager (đăng xuất Antigravity)
function deleteCredential(target = 'gemini:antigravity') {
  if (process.env.DRY_RUN === '1') {
    throw new Error('DRY_RUN is enabled - deleteCredential blocked');
  }
  if (process.platform !== 'win32') {
    throw new Error('Credential Manager delete is only supported on Windows');
  }
  if (!VALID_IDENTIFIER_REGEX.test(target)) {
    throw new Error(`Invalid target name: ${target}`);
  }
  const script = `
$sig = @"
using System;
using System.Runtime.InteropServices;
public class CredManDeleter {
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredDelete(string target, int type, int reserved);
}
"@
Add-Type -TypeDefinition $sig
if ([CredManDeleter]::CredDelete('${target}', 1, 0)) { Write-Output 'DELETED' } else { Write-Output 'NOT_FOUND' }
`;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout) => {
      if (err) return reject(new Error(err.message));
      const out = (stdout || '').trim();
      if (out.includes('DELETED')) return resolve(true);
      reject(new Error('Credential không tồn tại hoặc xóa thất bại'));
    });
  });
}

module.exports = {
  readBlob,
  writeBlob,
  decodeCredBlob,
  deleteCredential
};
