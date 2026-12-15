# multi-native

Công cụ dòng lệnh (CLI + TUI) quản lý nhiều tài khoản **Google Antigravity** và **Claude Code** trên Windows, Linux và macOS.

- Phần Antigravity chỉ chạy trên Windows; phần Claude chạy trên cả ba hệ điều hành.
- Không server, không giao diện web — mọi thao tác diễn ra trong terminal.
- Không cần cài dependency: chỉ dùng các module có sẵn của Node.js; npm chỉ dùng để cài lệnh.
- Chuyển tài khoản có backup, xác minh và tự hoàn tác khi thất bại.
- Xóa profile chỉ chuyển vào `.trash`, không xóa vĩnh viễn.

## Yêu cầu

| Thành phần | Yêu cầu |
| --- | --- |
| Node.js | >= 18 (`fetch`, `AbortSignal.timeout`) |
| Antigravity | Windows; đã cài; có `agy.exe` trong `~/.gemini/bin` và `%LOCALAPPDATA%\agy\bin` trên `PATH` |
| Claude Code | Windows/Linux/macOS; đã cài; đã đăng nhập ít nhất một lần nếu muốn dùng phần Claude |

Phần Antigravity chỉ chạy trên Windows vì dùng Windows Credential Manager, `taskkill.exe` và PowerShell. Phần Claude thao tác trên file nên chạy được trên Windows, Linux và macOS.

## Cài đặt

Cách khuyến nghị cho cả Windows, Linux và macOS:

```bash
git clone https://github.com/Kaine270802/multi-native.git
cd multi-native
npm install -g .
```

Hoặc cài dạng dev (symlink tới repo, sửa code không cần cài lại):

```bash
npm link
```

Kiểm tra:

```bash
multi-native --help
```

Trên Windows có thể nhấp đúp `app\install.cmd`; file này gỡ bản cũ (nếu có) rồi gọi `npm install -g` với thư mục repo.

Cập nhật bản đã cài:

```bash
npm uninstall -g multi-native
npm install -g .
```

Gỡ cài đặt:

```bash
npm uninstall -g multi-native
```

Lưu ý:

- Cài đặt chỉ áp dụng cho user hiện tại trên máy đang chạy. Mỗi máy clone repo cần chạy lệnh cài một lần; repo trên GitHub không tự cài lên máy khác.
- `npm install -g .` tạo liên kết (junction/symlink) từ thư mục global của npm tới repo. Nếu di chuyển hoặc xóa repo, chạy lại lệnh cài.
- Nếu `multi-native` không được nhận diện, kiểm tra thư mục global bin của npm (`npm prefix -g`) đã có trong `PATH` chưa.
- Trên Linux/macOS nếu gặp lỗi `EACCES`, cấu hình prefix cho user rồi cài lại:

  ```bash
  npm config set prefix ~/.local
  npm install -g .
  export PATH="$HOME/.local/bin:$PATH"
  ```

- Không cần chạy `npm install` trong thư mục dự án để tải dependency; dự án chỉ dùng module có sẵn của Node.js. Lệnh `npm install -g .` chỉ dùng để cài lệnh toàn cục.

Chạy trực tiếp không cần cài:

```bash
node app/multi-native.js
```

## Sử dụng

```text
multi-native                               Mở TUI chọn sản phẩm
multi-native antigravity                   Mở TUI Antigravity
multi-native antigravity list              Liệt kê profile (* = đang dùng)
multi-native antigravity switch <email>    Chuyển tài khoản Antigravity
multi-native antigravity add               Thêm tài khoản qua OAuth (mở trình duyệt)
multi-native antigravity logout            Gỡ credential khỏi máy (đăng xuất Antigravity)
multi-native antigravity remove <email>    Xóa profile → .trash
multi-native antigravity status            Trạng thái Antigravity + tiến trình dịch vụ
multi-native claude                        Mở TUI Claude
multi-native claude list                   Liệt kê profile Claude
multi-native claude capture                Chụp tài khoản Claude đang đăng nhập
multi-native claude switch <email>         Chuyển tài khoản Claude
multi-native claude remove <email>         Xóa profile Claude → .trash
multi-native claude status                 Trạng thái Claude
multi-native status                        Trạng thái cả hai sản phẩm
multi-native help                          In trợ giúp
```

Alias: `ls` = `list`, `use` = `switch`, `login` = `add`, `rm` = `remove`. Chạy không có tham số trong môi trường không tương tác sẽ in trợ giúp.

### Phím trong TUI

- Chung: `↑/↓` di chuyển · `Enter` chọn · `ESC` quay lại màn chọn sản phẩm · `Q` thoát.
- Antigravity: `Enter` chuyển tài khoản · `A` thêm · `R` xóa (bấm `R` lần nữa để xác nhận) · `D` chọn "Do not use the account" rồi `Enter` để xác nhận gỡ credential.
- Claude: `Enter` chuyển · `C` capture · `R` xóa profile.

### Thêm tài khoản Claude

1. Mở terminal khác, chạy `claude`.
2. Trong phiên Claude, gõ `/login` và đăng nhập bằng tài khoản muốn thêm.
3. Thoát phiên đó, quay lại TUI và bấm phím bất kỳ — công cụ tự capture vào profile.

## Cách hoạt động

### Antigravity (Windows Credential Manager)

- Nguồn xác thực chính là Windows Credential Manager, target `gemini:antigravity`. Các file token trong `~/.gemini` chỉ được đồng bộ để tương thích.
- Profile backup nằm trong `~/.gemini/accounts/<email-slug>/` với các file token:
  `oauth_creds.json`, `google_accounts.json`, `antigravity_oauth_token.json`.
- Khi chuyển tài khoản, pipeline thực hiện:
  1. Đọc `refresh_token` của profile đích.
  2. Backup credential hiện tại vào profile tương ứng.
  3. Mint `access_token` mới bằng OAuth client quét từ `agy.exe`.
  4. Ghi blob JSON vào keyring `gemini:antigravity`.
  5. Xác minh lớp 1: đọc lại keyring, gọi Google `userinfo`, so khớp email. Lệch → hoàn tác.
  6. Copy các file token của profile vào `~/.gemini`.
  7. Restart `language_server.exe` bằng `taskkill /F` (hoặc `SIGHUP` trên nền tảng khác), trừ khi `SIGNAL_MODE=off`.
  8. Xác minh lớp 2: gọi Connect RPC `GetUserStatus`, poll tối đa 30 giây. Nếu LS vẫn báo email cũ 3 lần → hoàn tác.
- Sau khi chuyển thành công, khởi động lại Antigravity để dùng tài khoản mới.
- Thêm tài khoản dùng OAuth 2.0 Authorization Code + PKCE:
  - Loopback server tạm trên `127.0.0.1` với cổng ngẫu nhiên, path `/callback`.
  - `state` ngẫu nhiên, `code_challenge` S256, `access_type=offline`.
  - Hết thời gian chờ sau 5 phút.
- OAuth client ID/secret và User-Agent không hardcode: quét từ `agy.exe` lúc chạy, có thể override bằng biến môi trường.

### Claude Code (file-based)

- Credential: `~/.claude/.credentials.json` (`claudeAiOauth`).
- Danh tính: `~/.claude.json` (`oauthAccount`).
- Capture: ghi `~/.claude/accounts/<email-slug>/claude_oauth.json` và `account.json`.
- Switch: backup tài khoản hiện tại, ghi atomic `claudeAiOauth` (giữ nguyên `mcpOAuth`) và cập nhật `oauthAccount` (giữ nguyên các cấu hình khác).
- Đóng các phiên `claude` đang chạy trước khi switch; mở phiên mới để nhận tài khoản.
- Xóa: chuyển profile vào `~/.claude/accounts/.trash/`.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `GEMINI_DIR` | `~/.gemini` | Thư mục dữ liệu Antigravity; hỗ trợ `~` |
| `SIGNAL_MODE` | `auto` | `off` = không restart `language_server` |
| `DRY_RUN` | (tắt) | `1` = chỉ log, không ghi keyring/file, không kill tiến trình |
| `TOKEN_FILES` | `oauth_creds.json,google_accounts.json,antigravity_oauth_token.json` | Danh sách file token của profile, phân tách bằng dấu phẩy |
| `AGY_CLIENT_ID` | quét từ `agy.exe` | Override OAuth client ID |
| `AGY_CLIENT_SECRET` | quét từ `agy.exe` | Override OAuth client secret |
| `AGY_USER_AGENT` | quét từ `agy.exe` | Override User-Agent khi gọi API Google |

Ví dụ chạy thử không ghi dữ liệu:

```bash
# Linux/macOS
DRY_RUN=1 multi-native antigravity switch you@gmail.com

# Windows (cmd)
set DRY_RUN=1 && multi-native antigravity switch you@gmail.com
```

## Dữ liệu và an toàn

- Không hardcode token/secret; secret OAuth được quét từ `agy.exe` lúc chạy.
- Token không bao giờ được ghi vào log.
- Trước khi ghi keyring/file luôn có backup; xác minh thất bại sẽ tự hoàn tác.
- Xóa profile = chuyển vào `.trash`. Khôi phục thủ công bằng cách chuyển thư mục trở lại:
  - Antigravity: `~/.gemini/accounts/.trash/<timestamp>-<slug>` → `~/.gemini/accounts/<slug>`
  - Claude: `~/.claude/accounts/.trash/<timestamp>-<slug>` → `~/.claude/accounts/<slug>`
- `app/settings.json` chỉ lưu `lastSwitchAt` (trạng thái runtime, đã nằm trong `.gitignore`).
- Credential Manager và `~/.claude/.credentials.json` là dữ liệu nhạy cảm — không chia sẻ hoặc commit.

## Kiểm thử

Kiểm thử tự động (không cần tài khoản thật):

```bash
npm test
# hoặc chạy từng file
node app/test/agy-client-pairing.test.js
node app/test/oauth-builder.test.js
```

`oauth-builder.test.js` cần `agy.exe` để quét client (hoặc đặt `AGY_CLIENT_ID`/`AGY_CLIENT_SECRET`).

Kiểm thử thủ công (cần máy đã cài Antigravity và có profile thật):

```bash
# Linux/macOS
MULTI_NATIVE_TEST_EMAIL=you@gmail.com node app/test/agy-client.js

# Windows (cmd)
set MULTI_NATIVE_TEST_EMAIL=you@gmail.com
node app\test\agy-client.js
```

```bash
node app/test/keyring-roundtrip.js   # chỉ trên Windows
```

- `agy-client.js`: refresh token thật và gọi thử API quota.
- `keyring-roundtrip.js`: chỉ chạy trên Windows, đọc rồi ghi lại **đúng bytes cũ** của `gemini:antigravity`; tự bỏ qua khi `DRY_RUN=1`.

## Cấu trúc

```text
package.json             Metadata + bin cho npm (cài bằng npm install -g .)
app/
  multi-native.js        Entry point CLI/TUI
  install.cmd            Windows: wrapper gọi npm install -g
  lib/
    agyclient.js         Quét OAuth client từ agy.exe, refresh token, userinfo
    keyring.js           Đọc/ghi/xóa Windows Credential Manager
    oauth.js             Luồng OAuth PKCE + loopback callback
    services.js          Dò agy/language_server và gọi Connect RPC
    claude.js            Capture/switch/remove profile Claude
  test/
    agy-client-pairing.test.js   Test ghép client ID/secret trong PE32+
    oauth-builder.test.js        Test PKCE và URL OAuth
    agy-client.js                Kiểm tra thủ công refresh token + quota
    keyring-roundtrip.js         Kiểm tra thủ công keyring
```

## Hạn chế

- Phần Antigravity phụ thuộc Windows và format nội bộ của Antigravity; bản cập nhật của `agy.exe` có thể làm thay đổi cách quét OAuth client.
- Trên Linux/macOS, các lệnh chuyển tài khoản Antigravity báo lỗi rõ ràng; chỉ phần Claude hoạt động đầy đủ.
- Không có auto-switch, quota dashboard hay web UI.
- Profile phải còn `refresh_token` hợp lệ; nếu token bị thu hồi hoàn toàn, phải đăng nhập lại bằng `add`.
- `logout` chỉ gỡ credential khỏi máy; profile vẫn còn trong `accounts` để chuyển lại sau.

## Xử lý sự cố

| Lỗi | Cách xử lý |
| --- | --- |
| `multi-native` không được nhận diện | Kiểm tra `npm prefix -g` và thêm thư mục global bin vào `PATH`; cài lại bằng `npm install -g .`; hoặc chạy `node app/multi-native.js` |
| `Chuyển tài khoản Antigravity chỉ hỗ trợ Windows...` | Dùng Windows cho Antigravity; trên Linux/macOS chỉ dùng phần Claude |
| `Could not find Antigravity client secret...` | Kiểm tra `~/.gemini/bin/agy.exe`; hoặc đặt `AGY_CLIENT_ID` + `AGY_CLIENT_SECRET` |
| `LS chưa phản hồi — kiểm tra lại sau` | Mở lại Antigravity; kiểm tra `language_server` đang chạy; có thể tăng thời gian chờ hoặc kiểm tra thủ công |
| Chuyển thành công nhưng Antigravity vẫn dùng tài khoản cũ | Khởi động lại Antigravity; kiểm tra `multi-native antigravity status` |
| Claude switch không có tác dụng | Đóng hết phiên `claude` đang chạy rồi mở phiên mới |
| OAuth không quay lại được callback | Kiểm tra trình duyệt/firewall có chặn `127.0.0.1`; thử lại trong vòng 5 phút |
