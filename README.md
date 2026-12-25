# Token AI: theo dõi token của ChatGPT, Claude và Gemini

Xem token của **ChatGPT (Codex)**, **Claude** và **Gemini** chạy lên xuống ngay trong thanh bên của Antigravity
hoặc VS Code, dù đang mở dự án nào.

*Track the tokens of ChatGPT (Codex), Claude and Gemini in the side bar of Antigravity or VS Code. The interface is in
Vietnamese.*

<img src="docs/token-ai-v1.png" width="620" alt="Bảng Token AI ở dưới cùng thanh bên: mỗi AI một đường lên xuống, số token mỗi phút và tổng">

Số trong hình là số giả để chụp.

## Cài đặt

1. Tải file [token-ai-v1.vsix](https://github.com/Trantrungchien2003/ai-token-tracker/raw/main/releases/token-ai-v1.vsix).
2. Mở Antigravity, bấm `Ctrl+Shift+X` để mở Extensions.
3. Bấm dấu `…` ở góc trên của Extensions, chọn **Install from VSIX…** rồi chọn file vừa tải.

Bảng hiện ở dưới cùng thanh bên Explorer, và dưới cùng thanh bên C# Dev Tools nếu máy có cài. Cài trong VS Code cũng làm
y như vậy. Đừng bấm đúp vào file `.vsix`, vì Windows có thể mở nhầm bằng Visual Studio.

## Dùng

- Bấm **15 phút**, **1 giờ**, **Hôm nay** hoặc **7 ngày** để đổi khoảng thời gian.
- Rê chuột lên biểu đồ để xem số ở từng thời điểm. Dùng bàn phím thì bấm `Tab` tới biểu đồ rồi bấm phím mũi tên.
- Kéo mép trên của bảng lên cao để có một biểu đồ lớn cho cả ba AI.
- Kéo tiêu đề **Token AI** sang chỗ khác nếu thích, ví dụ xuống khung dưới cạnh Terminal.
- Bấm chuột phải vào tiêu đề rồi chọn **Hide** để ẩn bảng. Bấm số ở thanh trạng thái để hiện lại.
- Bấm biểu tượng bảng ở góc phải để xem số đầy đủ: vào, ra, đọc cache, và từng phút, từng giờ hay từng ngày.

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

Model Claude hay GPT dùng trong khung chat của Antigravity được tính cho Claude hay ChatGPT.

Extension chỉ đọc file log có sẵn trên máy: không gửi gì ra mạng, không đọc mật khẩu hay khoá đăng nhập, không sửa file
log.

## Khi một số bị thiếu

Bấm `Ctrl+Shift+P`, chọn **Token AI: Kiểm tra nguồn log**. Bảng hiện ra ghi các thư mục đã tìm, số file log và lỗi gần
nhất. Bảng này không có nội dung trò chuyện.

## Tuỳ chỉnh

| Tên | Mặc định | Ý nghĩa |
|---|---|---|
| `aiTokenMeter.includeCacheReads` | tắt | Tính cả token đọc lại từ cache |
| `aiTokenMeter.showInStatusBar` | bật | Hiện tổng ở thanh trạng thái |

## Sửa code

Cần Node.js 22.18 trở lên.

```bash
npm install
npm test
npm run package
```

`src/sources` đọc log của từng AI, `src/usage` gộp và cộng số, `src/webview` vẽ bảng.
