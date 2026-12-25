# Token AI: theo dõi token của ChatGPT, Claude và Gemini

Xem token của **ChatGPT (Codex)**, **Claude** và **Gemini** chạy lên xuống và mỗi gói còn bao nhiêu phần trăm, ngay
trong thanh bên của Antigravity hoặc VS Code, dù đang mở dự án nào.

*Track the tokens of ChatGPT (Codex), Claude and Gemini, and how much of each plan is left, in the side bar of
Antigravity or VS Code. The interface is in Vietnamese.*

<img src="docs/token-ai-v1.1.png" width="620" alt="Bảng Token AI ở dưới cùng thanh bên: biểu đồ của ba AI, phần trăm còn lại của hạn mức 5 giờ và tuần, giờ đầy lại">

Số trong hình là số giả để chụp.

## Cài đặt

1. Tải file [token-ai-v1.1.vsix](https://github.com/Trantrungchien2003/ai-token-tracker/raw/main/releases/token-ai-v1.1.vsix).
2. Mở Antigravity, bấm `Ctrl+Shift+X` để mở Extensions.
3. Bấm dấu `…` ở góc trên của Extensions, chọn **Install from VSIX…** rồi chọn file vừa tải.
4. Tắt hẳn Antigravity rồi mở lại.

Bảng hiện ở dưới cùng thanh bên Explorer, và dưới cùng thanh bên C# Dev Tools nếu máy có cài. Cài trong VS Code cũng làm
y như vậy. Đừng bấm đúp vào file `.vsix`, vì Windows có thể mở nhầm bằng Visual Studio.

### Cập nhật từ v1 lên v1.1

Tải file mới rồi làm lại đúng bốn bước trên, không cần gỡ bản cũ. Nút **Restart Extensions** chưa đủ: nút **Hỏi lại** chỉ
hiện sau khi tắt hẳn rồi mở lại.

### Để có phần trăm còn lại

| AI | Cần có | Nếu chưa hiện |
|---|---|---|
| ChatGPT | Codex đăng nhập bằng tài khoản ChatGPT | Hỏi Codex một câu |
| Claude | Claude Code đăng nhập bằng tài khoản Claude | Mở Terminal, chạy `claude` rồi gõ `/login` |
| Gemini | Antigravity CLI (lệnh `agy`) từ bản 1.5.22 | Mở Terminal, chạy `agy` rồi đăng nhập |

Với Claude và Gemini, đăng nhập xong thì bấm nút **Hỏi lại** (hình mũi tên vòng) ở tiêu đề bảng.

## Các phiên bản

Bấm tên phiên bản để tải.

| Phiên bản | Có gì |
|---|---|
| [v1.1](https://github.com/Trantrungchien2003/ai-token-tracker/raw/main/releases/token-ai-v1.1.vsix) | Thêm phần trăm còn lại của gói ChatGPT, Claude và Gemini, giờ đầy lại, màu báo sắp hết và nút **Hỏi lại** |
| [v1](https://github.com/Trantrungchien2003/ai-token-tracker/raw/main/releases/token-ai-v1.vsix) | Bản đầu tiên: biểu đồ token lên xuống của ba AI, bảng số đầy đủ và tổng ở thanh trạng thái |

## Dùng

- Bấm **15 phút**, **1 giờ**, **Hôm nay** hoặc **7 ngày** để đổi khoảng thời gian.
- Rê chuột lên biểu đồ để xem số ở từng thời điểm. Dùng bàn phím thì bấm `Tab` tới biểu đồ rồi bấm phím mũi tên.
- Kéo mép trên của bảng lên cao để có một biểu đồ lớn cho cả ba AI.
- Kéo tiêu đề **Token AI** sang chỗ khác nếu thích, ví dụ xuống khung dưới cạnh Terminal.
- Bấm chuột phải vào tiêu đề rồi chọn **Hide** để ẩn bảng. Bấm số ở thanh trạng thái để hiện lại.
- Bấm biểu tượng bảng ở góc phải để xem số đầy đủ: mọi hạn mức còn lại, token vào, ra, đọc cache, và từng phút, từng
  giờ hay từng ngày.

## Gói còn bao nhiêu phần trăm

Dưới mỗi AI có một thanh cho mỗi hạn mức, ví dụ **5 giờ còn 63% ↻ 14:30**: hạn mức 5 giờ còn 63% và đầy lại lúc 14:30.
Thanh chuyển vàng khi còn từ 20% trở xuống, đỏ khi còn từ 10% trở xuống, và mờ đi khi số đã cũ. Thanh trạng thái hiện
hạn mức còn ít nhất của từng AI.

Các hãng chỉ cho biết phần trăm, không cho biết gói có tổng cộng bao nhiêu token.

| AI | Lấy từ đâu |
|---|---|
| ChatGPT | Codex ghi vào log sau mỗi lượt trả lời |
| Claude | Hỏi chương trình Claude Code trên máy |
| Gemini | Hỏi lệnh `agy usage` trên máy |

Token AI hỏi nhiều nhất 5 phút một lần khi AI đó đang được dùng, và 30 phút một lần khi không. Câu hỏi không gửi tin
nhắn nào cho AI nên không tốn token. Muốn có số mới ngay thì bấm nút **Hỏi lại** ở tiêu đề bảng. Không muốn hỏi thì tắt
`aiTokenMeter.askForLimits` trong Settings.

## Số token được tính thế nào

Token = token vào mới + token ra. Token ra có cả phần AI suy nghĩ. Token đọc lại từ cache để riêng vì mỗi lượt trả lời
đều đọc lại gần như cả cuộc trò chuyện, lớn gấp nhiều lần token mới. Muốn tính cả phần này thì bật
`aiTokenMeter.includeCacheReads` trong Settings.

Token được tính lúc AI trả lời xong một lượt, nên đường biểu đồ nhảy lên sau mỗi lượt.

| AI | Đọc từ | Có những gì |
|---|---|---|
| ChatGPT | `~/.codex/sessions` | Codex trong extension ChatGPT và dòng lệnh. Không có trang chatgpt.com. |
| Claude | `~/.claude/projects` | Claude Code trong extension và dòng lệnh. Không có trang claude.ai. |
| Gemini | `~/.gemini/antigravity*` | Khung chat của Antigravity và lệnh `agy`. |

Token của model Claude hay GPT dùng trong khung chat của Antigravity được tính cho Claude hay ChatGPT, nhưng trừ vào gói
Antigravity: xem dòng **Claude/GPT ở Antigravity** trong bảng số đầy đủ.

Token AI không tự gửi gì ra mạng, không đọc mật khẩu hay khoá đăng nhập, không sửa file log. Khi được hỏi hạn mức, Claude
Code và `agy` tự hỏi máy chủ của hãng bằng tài khoản đã đăng nhập sẵn trong chúng.

## Khi một số bị thiếu

Bấm `Ctrl+Shift+P`, chọn **Token AI: Kiểm tra nguồn log**. Bảng hiện ra ghi các thư mục đã tìm, số file log, chương
trình đã hỏi hạn mức và lỗi gần nhất. Bảng này không có nội dung trò chuyện.

## Tuỳ chỉnh

| Tên | Mặc định | Ý nghĩa |
|---|---|---|
| `aiTokenMeter.askForLimits` | bật | Hỏi Claude Code và `agy` xem gói còn bao nhiêu phần trăm |
| `aiTokenMeter.includeCacheReads` | tắt | Tính cả token đọc lại từ cache |
| `aiTokenMeter.showInStatusBar` | bật | Hiện tổng và phần trăm còn lại ở thanh trạng thái |

## Sửa code

Cần Node.js 22.18 trở lên.

```bash
npm install
npm test
npm run package
```

`src/sources` đọc log của từng AI, `src/limits` lấy phần trăm còn lại, `src/usage` gộp và cộng số, `src/webview` vẽ
bảng.
