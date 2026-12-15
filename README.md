# multi-native

![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=nodedotjs&logoColor=white)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-blue)
![Interface](https://img.shields.io/badge/interface-CLI%20%2F%20TUI-black)

Quản lý nhiều tài khoản **Google Antigravity** và **Claude Code** ngay trong terminal. Chuyển qua lại giữa các tài khoản mà không phải đăng xuất rồi đăng nhập lại.

- **Antigravity:** chuyển tài khoản qua Windows Credential Manager, có backup, xác minh và tự hoàn tác keyring nếu thất bại.
- **Claude Code:** capture và chuyển profile từ `~/.claude`, giữ nguyên `mcpOAuth` và các cấu hình khác.
- **An toàn:** không lưu token trong mã nguồn; xóa profile chỉ chuyển vào `.trash`.
- **Gọn:** CLI + TUI, không dependency, không cần server thường trực, không có web UI quản lý.

> Đây là công cụ cá nhân, không phải sản phẩm chính thức của Google hay Anthropic. Dùng cho tài khoản của chính bạn và tự chịu rủi ro.

## Nền tảng hỗ trợ

| Tính năng | Windows | Linux | macOS |
| --- | :---: | :---: | :---: |
| Chuyển tài khoản Antigravity | ✅ | ❌ | ❌ |
| Thêm tài khoản Antigravity (OAuth) | ✅ | ❌ | ❌ |
| Gỡ credential Antigravity (`logout`) | ✅ | ❌ | ❌ |
| Xem/xóa profile Antigravity đã có | ✅ | ✅ | ✅ |
| Quản lý Claude Code | ✅ | ✅ | ✅ |
| CLI / TUI | ✅ | ✅ | ✅ |

Phần Antigravity dùng Windows Credential Manager, `taskkill.exe` và PowerShell. Trên Linux/macOS, các lệnh `switch`, `add`, `logout` của Antigravity sẽ báo lỗi rõ ràng; phần Claude vẫn hoạt động bình thường.

## Yêu cầu

| Thành phần | Yêu cầu |
| --- | --- |
| Node.js | >= 18 (`fetch`, `AbortSignal.timeout`) |
| Antigravity | Windows; đã cài; có `agy.exe` trong `%USERPROFILE%\.gemini\bin` (hoặc `GEMINI_DIR\bin`); nên đăng nhập ít nhất một lần |
| Claude Code | Đã cài; đã đăng nhập ít nhất một lần nếu muốn dùng phần Claude |

`GEMINI_DIR` có thể trỏ `agy.exe` và dữ liệu Antigravity sang thư mục khác. Claude luôn dùng `~/.claude` và `~/.claude.json` (`~` là thư mục home của user).

## Cài đặt

### npm (khuyến nghị, dùng cho cả 3 HĐH)

```bash
git clone https://github.com/k278-ugotthis/multi-native.git
cd multi-native
npm install -g .
```

Kiểm tra:

```bash
multi-native --version
multi-native --help
```

### Windows: một chạm

Chạy `app\install.cmd` trong terminal (hoặc nhấp đúp). File này kiểm tra `npm`, gỡ bản cũ nếu có rồi chạy `npm install -g` với thư mục repo.

### Cài dạng dev

Symlink tới repo, sửa code không cần cài lại:

```bash
npm uninstall -g multi-native
npm link
```

Nếu đã cài bản global, chạy `npm uninstall -g multi-native` trước để tránh lỗi `EEXIST`.

### Chạy không cần cài

```bash
node app/multi-native.js
```

### Cập nhật / gỡ

Vì bản cài từ repo thường là liên kết tới thư mục repo, `git pull` là đủ để cập nhật code:

```bash
cd multi-native
git pull
```

Nếu `package.json`/`bin` thay đổi hoặc npm không nhận code mới, cài lại:

```bash
npm uninstall -g multi-native
npm install -g .
```

Gỡ hoàn toàn:

```bash
npm uninstall -g multi-native
```

### Lưu ý cài đặt

- Mặc định cài cho user hiện tại; mỗi máy clone repo cần chạy lệnh cài một lần. Repo trên GitHub không tự cài lên máy khác.
- `npm install -g .` thường tạo liên kết (junction/symlink) từ thư mục global của npm tới repo. Nếu di chuyển hoặc xóa repo, chạy lại lệnh cài.
- Nếu `multi-native` không được nhận diện, kiểm tra thư mục global bin của npm (`npm prefix -g`) đã có trong `PATH` chưa.
- Trên Linux/macOS nếu gặp lỗi `EACCES`:

  ```bash
  npm config set prefix ~/.local
  npm install -g .
  export PATH="$HOME/.local/bin:$PATH"
  ```

- Không cần chạy `npm install` trong thư mục dự án để tải dependency; dự án chỉ dùng module có sẵn của Node.js. Lệnh `npm install -g .` chỉ dùng để cài lệnh toàn cục.

## Bắt đầu nhanh

```bash
multi-native
```

Mở TUI chọn sản phẩm. Hoặc dùng trực tiếp:

```bash
# xem tài khoản hiện có
multi-native antigravity list
multi-native claude list

# thêm và chuyển tài khoản Antigravity
multi-native antigravity add
multi-native antigravity switch you@gmail.com

# capture và chuyển tài khoản Claude
multi-native claude capture
multi-native claude switch you@gmail.com

# xem trạng thái cả hai
multi-native status
```

Sau khi chuyển Antigravity, khởi động lại Antigravity. Trước khi chuyển Claude, đóng các phiên `claude` đang chạy; sau đó mở phiên mới.

## Lệnh

### Antigravity

| Lệnh | Mô tả |
| --- | --- |
| `multi-native antigravity` | Mở TUI Antigravity (cần terminal tương tác) |
| `multi-native antigravity list` | Liệt kê profile (`*` = đang dùng) |
| `multi-native antigravity switch <email>` | Chuyển tài khoản (Windows) |
| `multi-native antigravity add` | Thêm tài khoản qua OAuth, mở trình duyệt (Windows) |
| `multi-native antigravity logout` | Gỡ credential khỏi máy, tương đương đăng xuất (Windows) |
| `multi-native antigravity remove <email>` | Xóa profile → `.trash` |
| `multi-native antigravity status` | Trạng thái + tiến trình `agy`/`language_server` |

### Claude Code

| Lệnh | Mô tả |
| --- | --- |
| `multi-native claude` | Mở TUI Claude; không có TTY thì in trạng thái |
| `multi-native claude list` | Liệt kê profile Claude |
| `multi-native claude capture` | Chụp tài khoản Claude đang đăng nhập |
| `multi-native claude switch <email>` | Chuyển tài khoản Claude |
| `multi-native claude remove <email>` | Xóa profile Claude → `.trash` |
| `multi-native claude status` | Trạng thái Claude |

### Chung

| Lệnh | Mô tả |
| --- | --- |
| `multi-native` | Mở TUI chọn sản phẩm; không có TTY thì in trợ giúp |
| `multi-native status` | Trạng thái Antigravity + Claude |
| `multi-native help` | In trợ giúp (`--help`, `-h`) |
| `multi-native --version` | In phiên bản (`-v`) |

Alias cho lệnh Antigravity: `ls` = `list`, `use` = `switch`, `login` = `add`, `rm` = `remove`.

Trong môi trường không tương tác, `multi-native` và `multi-native antigravity` in trợ giúp; `multi-native claude` in trạng thái Claude.

## Phím trong TUI

- **Chung:** `↑/↓` di chuyển · `Enter` chọn · `ESC` quay lại màn chọn sản phẩm · `Q` thoát · `Ctrl+C` thoát.
- **Antigravity:** `Enter` chuyển · `A` thêm · `R` xóa (bấm `R` lần nữa để xác nhận) · `D` chọn "Do not use the account" rồi `Enter` để xác nhận gỡ credential.
- **Claude:** `Enter` chuyển · `C` capture · `R` xóa profile. **`R` xóa ngay, không hỏi lại**; profile được chuyển vào `.trash` nên vẫn có thể khôi phục thủ công.

## Thêm tài khoản

### Antigravity

```bash
multi-native antigravity add
```

Công cụ mở trình duyệt với OAuth 2.0 Authorization Code + PKCE, lưu profile mới vào `~/.gemini/accounts/`. Lệnh này **không tự chuyển** tài khoản; chạy `switch` sau khi thêm.

Luồng OAuth dùng loopback tạm trên `127.0.0.1` với cổng ngẫu nhiên và hết hạn sau 5 phút. Nếu profile của email đó đã tồn tại, công cụ không ghi đè.

### Claude Code

1. Mở terminal khác, chạy `claude`.
2. Trong phiên Claude, gõ `/login` và đăng nhập bằng tài khoản muốn thêm.
3. Thoát phiên đó, rồi chạy:

   ```bash
   multi-native claude capture
   ```

   Hoặc trong TUI Claude chọn "Capture tài khoản đang đăng nhập" / "Thêm tài khoản". Mục "Thêm tài khoản" sẽ chờ bạn đăng nhập xong, bấm phím bất kỳ rồi tự capture.

Capture lại cùng email sẽ cập nhật profile đó bằng credential hiện tại.

## Cách hoạt động

### Antigravity (Windows Credential Manager)

- Nguồn xác thực chính là Windows Credential Manager, target `gemini:antigravity`. Các file token trong `~/.gemini` chỉ được đồng bộ để tương thích.
- Profile nằm trong `~/.gemini/accounts/<email-slug>/` với các file token:
  `oauth_creds.json`, `google_accounts.json`, `antigravity_oauth_token.json`.
- Pipeline chuyển tài khoản:
  1. Đọc `refresh_token` của profile đích.
  2. Backup credential hiện tại vào profile tương ứng.
  3. Mint `access_token` mới bằng OAuth client quét từ `agy.exe`.
  4. Ghi blob JSON vào keyring `gemini:antigravity`.
  5. Xác minh lớp 1: đọc lại keyring, gọi Google `userinfo`, so khớp email. Lệch → hoàn tác keyring.
  6. Copy các file token của profile vào `~/.gemini`.
  7. Restart `language_server.exe` bằng `taskkill /F`, trừ khi `SIGNAL_MODE=off`.
  8. Xác minh lớp 2 (nếu tìm thấy `language_server` và có signal): gọi Connect RPC `GetUserStatus`, poll tối đa 30 giây. Nếu LS vẫn báo email cũ 3 lần → hoàn tác keyring.
- OAuth client được quét từ `agy.exe` lúc chạy; secret không hardcode và có thể override bằng biến môi trường. Client ID công khai có fallback nếu không quét được.

### Claude Code (file-based)

- Credential: `~/.claude/.credentials.json` (`claudeAiOauth`).
- Danh tính: `~/.claude.json` (`oauthAccount`).
- Capture: ghi `~/.claude/accounts/<email-slug>/claude_oauth.json` và `account.json`.
- Switch: backup tài khoản hiện tại, ghi atomic `claudeAiOauth` (giữ nguyên `mcpOAuth`) và cập nhật `oauthAccount` (giữ nguyên các cấu hình khác).
- Xóa: chuyển profile vào `~/.claude/accounts/.trash/`.

## Dữ liệu lưu ở đâu

| Dữ liệu | Đường dẫn |
| --- | --- |
| Antigravity — credential đang dùng | Windows Credential Manager: `gemini:antigravity` |
| Antigravity — profile | `~/.gemini/accounts/<email-slug>/` |
| Antigravity — thùng rác | `~/.gemini/accounts/.trash/` |
| Claude — credential đang dùng | `~/.claude/.credentials.json` |
| Claude — danh tính | `~/.claude.json` |
| Claude — profile | `~/.claude/accounts/<email-slug>/` |
| Claude — thùng rác | `~/.claude/accounts/.trash/` |
| Cấu hình runtime | `app/settings.json` (chỉ `lastSwitchAt`) |

Xóa profile chỉ chuyển thư mục vào `.trash`, không xóa vĩnh viễn. Khôi phục bằng cách chuyển thư mục trở lại:

- Antigravity: `~/.gemini/accounts/.trash/<timestamp>-<slug>` → `~/.gemini/accounts/<slug>`
- Claude: `~/.claude/accounts/.trash/<timestamp>-<slug>` → `~/.claude/accounts/<slug>`

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `GEMINI_DIR` | `~/.gemini` | Thư mục dữ liệu Antigravity; hỗ trợ `~` |
| `SIGNAL_MODE` | `auto` | `off` = không restart `language_server`; giá trị khác = bật signal |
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

# Windows (PowerShell)
$env:DRY_RUN = "1"; multi-native antigravity switch you@gmail.com
```

## An toàn

- Không lưu token trong mã nguồn; OAuth client secret được quét từ `agy.exe` lúc chạy hoặc lấy từ biến môi trường.
- Token không được ghi vào log.
- Trước khi switch luôn backup tài khoản hiện tại; xác minh keyring thất bại sẽ tự hoàn tác.
- OAuth loopback chỉ bind `127.0.0.1`, dùng `state` ngẫu nhiên và PKCE S256.
- Profile và `.trash` chứa refresh token dạng file — bảo vệ thư mục home, không commit hoặc chia sẻ.
- `remove` chỉ xóa profile local; không đăng xuất tài khoản đang dùng. Dùng `logout` nếu muốn gỡ credential khỏi máy.
- Xóa vào `.trash` không xóa vĩnh viễn; muốn xóa hẳn phải xóa thư mục trong `.trash`.
- Nên chạy `DRY_RUN=1` trước khi thử nghiệm thao tác trên tài khoản quan trọng.

## Kiểm thử

Kiểm thử tự động (không cần tài khoản thật):

```bash
npm test
# hoặc chạy từng file
node app/test/agy-client-pairing.test.js
node app/test/oauth-builder.test.js
```

`oauth-builder.test.js` cần `agy.exe` để quét OAuth client, hoặc đặt `AGY_CLIENT_ID` + `AGY_CLIENT_SECRET` bằng giá trị test bất kỳ (không dùng credential thật).

Kiểm thử thủ công:

```bash
# refresh token thật + gọi thử API quota
# Linux/macOS
MULTI_NATIVE_TEST_EMAIL=you@gmail.com node app/test/agy-client.js

# Windows (cmd)
set MULTI_NATIVE_TEST_EMAIL=you@gmail.com
node app\test\agy-client.js
```

```bash
# chỉ trên Windows: đọc và ghi lại đúng bytes cũ của keyring
node app/test/keyring-roundtrip.js
```

`keyring-roundtrip.js` tự bỏ qua khi `DRY_RUN=1`.

## Phát triển

```bash
git clone https://github.com/k278-ugotthis/multi-native.git
cd multi-native
npm uninstall -g multi-native   # nếu đã cài bản cũ
npm link                        # cài lệnh toàn cục, trỏ về repo
npm test                        # chạy test tự động
node app/multi-native.js
```

- Không có bước build; code là CommonJS thuần, chỉ dùng module có sẵn của Node.js.
- `npm pack` tạo package để kiểm tra nội dung publish; file `.tgz` đã nằm trong `.gitignore`.
- `package.json` khai báo `bin` và `files`; test không được đóng gói khi publish.

## Cấu trúc

```text
package.json             Metadata + bin cho npm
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

- Chuyển/đăng nhập/gỡ credential Antigravity chỉ chạy trên Windows. Trên Linux/macOS chỉ xem/xóa được profile đã có (nếu có dữ liệu).
- Phần Antigravity phụ thuộc format nội bộ của Antigravity; bản cập nhật của `agy.exe` có thể làm thay đổi cách quét OAuth client.
- Xác minh lớp 2 chỉ chạy khi tìm thấy `language_server` và có signal; nếu không, chỉ xác minh lớp 1 (keyring + Google `userinfo`).
- Không có auto-switch, quota dashboard hay web UI.
- Profile phải còn `refresh_token` hợp lệ; nếu token bị thu hồi hoàn toàn, phải đăng nhập lại bằng `add`.
- Profile không tự đồng bộ giữa các máy; mỗi máy có dữ liệu riêng trong home.
- Không phải công cụ chính thức; việc chuyển tài khoản có thể ảnh hưởng đến phiên đang chạy và không được nhà cung cấp hỗ trợ.

## Xử lý sự cố

| Lỗi | Cách xử lý |
| --- | --- |
| `multi-native` không được nhận diện | Kiểm tra `npm prefix -g` và thêm thư mục global bin vào `PATH`; cài lại bằng `npm install -g .`; hoặc chạy `node app/multi-native.js` |
| `npm install -g .` báo `EEXIST` | Chạy `npm uninstall -g multi-native` rồi cài lại; trên Windows dùng `app\install.cmd` |
| `npm link` báo `EEXIST` | Gỡ bản global trước: `npm uninstall -g multi-native`, rồi `npm link` |
| `Chuyển tài khoản Antigravity chỉ hỗ trợ Windows...` | Dùng Windows cho Antigravity; trên Linux/macOS chỉ dùng phần Claude |
| `Could not find Antigravity client secret...` | Kiểm tra `~/.gemini/bin/agy.exe`; hoặc đặt `AGY_CLIENT_ID` + `AGY_CLIENT_SECRET` |
| `LS chưa phản hồi — kiểm tra lại sau` | Mở lại Antigravity; kiểm tra `language_server` đang chạy; kiểm tra `multi-native antigravity status` |
| Chuyển thành công nhưng Antigravity vẫn dùng tài khoản cũ | Khởi động lại Antigravity; kiểm tra `multi-native antigravity status` |
| Claude switch không có tác dụng | Đóng hết phiên `claude` đang chạy rồi mở phiên mới |
| OAuth không quay lại được callback | Kiểm tra trình duyệt/firewall có chặn `127.0.0.1`; thử lại trong vòng 5 phút |
| `EACCES` khi cài trên Linux/macOS | Cấu hình npm prefix cho user và thêm `~/.local/bin` vào `PATH` (xem mục Cài đặt) |

## FAQ

**Có cần đăng xuất tài khoản cũ trước khi chuyển không?**
Không. Antigravity chuyển bằng keyring; Claude chuyển bằng file profile. Tuy nhiên nên đóng các phiên `claude` đang chạy trước khi switch Claude.

**`add` có tự chuyển sang tài khoản mới không?**
Không. `add` chỉ tạo profile. Chạy `switch <email>` sau đó.

**`remove` và `logout` khác nhau thế nào?**
`remove` xóa profile local (chuyển vào `.trash`). `logout` gỡ credential đang dùng khỏi Windows Credential Manager, tương đương đăng xuất Antigravity.

**Có tự chuyển khi hết quota không?**
Không. Công cụ chỉ chuyển khi bạn yêu cầu.

**Có web UI không?**
Không. Chỉ CLI và TUI trong terminal. OAuth có mở một trang callback tạm trên `127.0.0.1`, nhưng không phải giao diện quản lý.

**Dùng được trên Linux/macOS không?**
Phần Claude có. Phần Antigravity chỉ chạy trên Windows (trừ việc xem/xóa profile đã có).

**Xóa profile có mất tài khoản Google/Claude không?**
Không. Chỉ xóa bản lưu local; tài khoản trên dịch vụ vẫn còn.

**Token có bị ghi ra log không?**
Không. Log chỉ có email/trạng thái; nội dung token không được in.

**Có cần quyền admin không?**
Thường không. Việc ghi Credential Manager và đọc/ghi file trong home diễn ra dưới user hiện tại; nếu môi trường của bạn chặn PowerShell hoặc quyền ghi file, hãy chạy terminal với quyền phù hợp.

**Có dùng được với tài khoản Workspace không?**
Có. Profile Antigravity lưu `account_type` và dùng `auth_method=workspace` khi phù hợp. Một số tổ chức có thể chặn OAuth hoặc yêu cầu quản trị viên cấp quyền.
