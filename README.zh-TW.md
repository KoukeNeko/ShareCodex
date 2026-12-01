<p align="center">
  <img src="build/appicon.png" alt="ShareCodex" width="128">
</p>

<h1 align="center">ShareCodex</h1>

<p align="center">
  <strong>一份訂閱，多人共用，用量一目了然。</strong><br>
  看清每個共用的 Claude 與 ChatGPT 方案還剩多少，以及誰用了多少。
</p>

<p align="center">
  <a href="README.md">English</a> | 繁體中文
</p>

<p align="center">
  <a href="https://github.com/KoukeNeko/ShareCodex/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/KoukeNeko/ShareCodex?style=for-the-badge&logo=github&label=RELEASE&color=225ED6"></a>
  <a href="https://github.com/KoukeNeko/ShareCodex/releases"><img alt="GitHub downloads" src="https://img.shields.io/github/downloads/KoukeNeko/ShareCodex/total?style=for-the-badge&logo=github&label=DOWNLOADS&color=4CAF50"></a>
  <img alt="macOS | Windows | Linux" src="https://img.shields.io/badge/CLIENT-macOS%20%7C%20Windows%20%7C%20Linux-414141?style=for-the-badge&logo=apple&logoColor=white">
  <a href="https://github.com/KoukeNeko/ShareCodex/pkgs/container/sharecodex-server"><img alt="Server image" src="https://img.shields.io/badge/SERVER-ghcr.io-2496ED?style=for-the-badge&logo=docker&logoColor=white"></a>
  <a href="https://github.com/KoukeNeko/ShareCodex/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/KoukeNeko/ShareCodex?style=for-the-badge&logo=github&label=STARS&color=225ED6"></a>
</p>

<p align="center">
  <a href="https://github.com/KoukeNeko/ShareCodex/releases/latest">下載</a>
  · <a href="#開始使用">開始使用</a>
  · <a href="#架設-server">架設 server</a>
</p>

幾個人共用 Claude Max／Pro、ChatGPT Plus 與 Google AI 訂閱時，provider 只告訴你一件事：整個帳號用掉多少。
ShareCodex 補上其餘的部分——**每個 5 小時與每週額度還剩多少、每個人分到多少、每個人大約用了多少，
以及用在哪些模型上。**

每位成員在自己電腦上執行一個常駐選單列（macOS）或系統匣（Windows）的小 app；Linux 機器（例如透過 SSH
使用的主機）則執行命令列 agent。它讀取電腦上原本就有的
Claude Code、Codex 與 Antigravity 紀錄，透過官方 CLI 確認目前登入的帳號，再把 token 用量同步到你自架的 server。

只計算 coding agent 的用量：Claude Code（包含 Claude Desktop 的 Code 分頁與 Cowork）、Codex CLI、
桌面 app 與 IDE 擴充功能，以及 Antigravity 的 CLI（`agy`）。不計算 Claude Desktop 或網頁版的聊天、
ChatGPT 網頁聊天，也不計算對話內容經過加密的 Antigravity IDE。Antigravity 帳號顯示 Gemini 與 Claude 的
5 小時額度，讀到額度前改顯示近期用量。

## 實際畫面

<p align="center">
  <img src="docs/images/popup-light.png" width="49%" alt="桌面 popup 帳號">
  <img src="docs/images/popup-dark.png" width="49%" alt="桌面 popup 我的用量（深色）">
</p>

<p align="center">
  <img src="docs/images/admin-overview.png" width="49%" alt="管理介面總覽">
  <img src="docs/images/admin-accounts.png" width="49%" alt="管理介面帳號（深色）">
</p>

<p align="center">
  <img src="docs/images/dashboard.png" width="49%" alt="公開儀表板（深色）">
  <img src="docs/images/dashboard-usage.png" width="49%" alt="公開儀表板用量">
</p>

## 能看到什麼

### 所有共用帳號一眼看完

**帳號**分頁最上方是一個帳號：5 小時額度還剩多少、何時重置，以及照目前速度撐不撐得到重置。撐不到時，
popup 會寫出何時用完、之後要等多久，以及哪個帳號還有餘裕。其他帳號依序列在下方，顯示各自 5 小時額度
的剩餘；底部是你今天的 tokens 與估計費用。點開帳號可以看它的每週額度、成員、模型與用量圖表。

數字直接來自 Claude Code、Codex 與 Antigravity；Antigravity 帳號有 Gemini 與 Claude 兩個 5 小時額度，
GPT-OSS 也計入 Claude 額度。帳號依 server 的順序排列，你的電腦登入中的帳號排最前面；也可以在設定的
**帳號排序**改成 5 小時或每週用量最多的在前，或拖曳列上的把手自訂順序。

### 自己的用量

**我的用量**列出你在所有帳號 24 小時、7 天、30 天或 90 天內的用量，可切換成依 API 價格估算的費用或
tokens：整段期間的圖表；輸入、快取輸入、快取寫入與輸出，以及快取省下的費用；依模型與依工具的用量與
工作階段數。可以只看單一裝置或單一工具。Claude Code fast mode 的請求依 fast mode 價格計算，並另外列出。

### 誰用了多少

點開帳號後，每位成員有一條估計用量的進度列，並在分配的位置標上刻度。超過分配的人會標示**超出分配**。
有額度消耗、卻對不到任何人紀錄的部分列為**未歸屬**，不會硬算到某個人頭上。
每位成員下方會再依裝置拆分，看出用量來自哪台電腦。點成員可以看他的用量，內容與**我的用量**相同。

### 誰正在用哪個帳號

每個帳號都會列出目前在 Claude Code、Codex 或 `agy` 登入它的人，你自己電腦正在用的帳號會標上**你**。
登出或電腦離線約 15 分鐘後，就會從名單中消失。Claude Desktop 的登入與 CLI 分開，因此另外計算：
Desktop 最近一次使用 Claude Code 後的 15 分鐘內，會列在那次使用的帳號下。

### 用在哪些模型

每個額度視窗也會依模型拆分——請求數、tokens 與估計占比——一眼看出這週是花在 Opus，
還是一長串的 Sonnet。模型依估計占比排列，估計占比會依價格加權 tokens；
在設定的**模型排序**可以改成依 tokens 排列。

### 用量趨勢

視窗切換下方的折線圖顯示最近 5 小時或 7 天內各模型的 tokens，每 5 分鐘一個點（每週圖每 3 小時一個點）。
開啟**累積**時畫出累積量，在每次重置處歸零重算，重置以標上時間的虛線標出，因此重置後仍看得到上一個視窗的用量；
關閉時則顯示每段時間內的用量。可以在所有人與單一成員之間切換，游標移到圖上可以看到數值。
在設定開啟**圖表完整細節**，改為每分鐘一個點（每週圖每半小時一個點）。

折線圖下方的短長條圖依模型堆疊每小時（每週圖為每天）的 tokens，時間軸與折線圖相同；圖表起訖不足一小時或一天的部分，
長條較窄。長條圖會隨成員切換，不受**累積**影響。

### 第三方模型

Claude Code 與 Claude Desktop 可以透過閘道使用其他廠商的模型。這些請求會記在客戶端當時使用的帳號下，
在折線圖上以虛線顯示，並列在獨立的**第三方模型**清單，進度列與該帳號自己的模型同一比例，
但不計入額度、估計用量或分配。清單涵蓋的時間與折線圖相同，不只是目前的額度視窗。透過 OpenCodex 或
Ollama（`ollama launch claude`）使用的模型會標上 **OCX** 或 **Ollama**。

從 Claude Code 或 Claude Desktop 經 OpenCodex 使用的 ChatGPT 模型會用到 ChatGPT 訂閱，因此計入這台電腦
Codex 登入的帳號，以獨立的 OCX 列顯示。若 OpenCodex 自己的請求紀錄顯示是由池中另一個帳號處理，
該請求仍列為第三方。

### 一條連結就能加入

admin 在網頁管理介面產生一次性加入連結；已加入的成員也能在**設定 › 加入連結**替自己的其他電腦產生連結，
每條連結附 QR code 並標示是否已使用，用不到的可以刪除。成員把連結貼進 app，照常在 Claude Code、Codex 或
`agy` 登入共用帳號，就會自動加入該帳號。

### 成員與裝置

**設定 › 成員與裝置**列出每位成員與他們的裝置，以及各自最後同步的時間。成員可以在這裡撤銷自己的裝置。
server 上第一位加入的成員是管理員，可以撤銷任何人的裝置，也能把管理員移轉給其他成員；管理員被刪除時，
由最早加入的成員接手。

### 通知

app 可以在帳號額度降到你設定的剩餘比例（10% 到 30%）時通知你，並附上照目前速度何時用完；也可以在額度
重置時、以及同步失敗超過 10 分鐘時通知。點通知會開啟該帳號。各項都在**設定 › 通知**中設定。

### 把帳號釘選在螢幕上

帳號頁面上方的大頭針會把這個帳號放進一個獨立的小視窗，固定在其他視窗之上。拖曳標題列可以移動，下次啟動
app 時會出現在原本的位置。按 × 關閉並取消釘選。離開帳號改到設定的**帳號**中操作。

### 分享成圖片

重新整理左邊的按鈕會把整個 popup 完整複製成一張圖片，不必捲動，可以直接貼上。
圖中的電子郵件會換成「帳號 1」「帳號 2」等。

### 在背景安靜運作

server 連不上時照常記錄，恢復連線後再上傳。可以設定登入時啟動，開啟時自動更新，也不會跳出任何終端機視窗。

### 在瀏覽器管理

成員、加入連結、帳號名稱、分配權重與裝置，都在 server 的 `/admin/` 管理，不需要進入容器下指令。管理介面能看到
popup 上所有成員的全部資訊，另外還有 24 小時、7 天或 30 天內依成員、帳號與模型統計的用量。
在用量頁或成員頁點成員，就能看他的用量，細到每台裝置。

### 任何人都能開的儀表板

admin 可以在 `/dashboard` 公開唯讀儀表板：每個帳號的額度視窗、用量圖表、成員的估計用量與模型，每分鐘更新一次；寬螢幕上每個額度視窗的圖表與清單並排。
圖表和 popup 一樣，可以用**累積**切換每段時間的用量與累計值。帳號依管理介面設定的順序排列，也可以改成 5 小時或每週用量最多的在前。
另有獨立的用量頁 `/dashboard/usage`，列出 24 小時、7 天或 30 天內依成員、帳號與模型統計的用量，
也能點成員看他依帳號與模型統計的用量。
容量模擬頁 `/dashboard/capacity` 顯示與管理介面相同的容量分析，但不含方案備註。
在手機上可以用 Chrome 把儀表板安裝成獨立的 App。
不會顯示電子郵件與裝置名稱；仍以電子郵件命名的帳號會顯示為帳號 1、帳號 2 等。預設關閉，在**設定**中開啟。

## 隱私設計

- 離開電腦的只有 token 數、模型名稱、時間與額度百分比。
- prompt、回應內容、工作目錄與專案路徑從不寫入帳本，也不會上傳。
- 帳號以單向雜湊識別；server 只保留遮罩過的 email（例如 `al***@example.com`），讓 admin 分辨是哪個帳號。
- 會讀取 Claude Code 自己的登入資訊（macOS 從 Keychain，其他平台從 `.credentials.json`），只用來向
  Anthropic 查詢該帳號的額度。在 **Claude 額度** 新增的帳號使用 ShareCodex 自己的登入，存放在系統的
  憑證儲存區（Linux 為僅限擁有者讀取的檔案），用途相同。`agy` 的登入資訊從系統憑證儲存區讀取，只用來向
  Google 查詢該帳號的額度，不會刷新；macOS 第一次讀取前會先詢問。任何 token 都不會上傳、不會寫進 log，
  也不會寫入帳本。其他帳號身分來自 `claude auth status`、Codex 自己的 app server、Claude
  Desktop 存放 Claude Code session 的資料夾名稱，以及 `agy` 使用的 `~/.gemini/google_accounts.json`
  中目前啟用的帳號。
- server 由你自己架設，沒有第三方服務、分析或追蹤。

## 開始使用

1. **向架設 ShareCodex server 的人取得加入連結。**
2. **安裝 app**（見[取得 app](#取得-app)），從選單列或系統匣開啟。
3. **貼上加入連結。** 每台電腦各需要一條連結，所有裝置的用量都算在同一個人名下。第一台加入後，
   下一台的連結可以從 **設定 › 新增裝置** 或 `sharecodex invite` 取得。Linux 請見
   [Linux 與 SSH 主機](#linux-與-ssh-主機)。
4. **照常在 Claude Code、Codex 或 `agy` 登入共用帳號。** app 看到該帳號後就會出現。
5. **取得 Claude 的額度。** Claude Code 自己的登入會自動讀取。只在 Claude Desktop 使用的帳號，
   在 **設定 › Claude 額度 › 新增帳號** 登入即可（Linux 用 `sharecodex claude-login`）。同一處的
   statusLine 擷取則從 Claude Code 工作階段讀取；原本的 statusLine 照常顯示，停用時會還原原本的設定。

加入之前的歷史用量不會上傳。

## 架設 server

需要 Docker。server 本身不處理 TLS，請放在反向代理（例如 Caddy、nginx 或 Cloudflare Tunnel）後面。

從[最新 release](https://github.com/KoukeNeko/ShareCodex/releases/latest) 下載
`sharecodex-server-compose.zip`。它使用已發佈的映像檔 `ghcr.io/koukeneko/sharecodex-server`
（linux/amd64 與 linux/arm64），並固定在該 release 的版本。

```bash
unzip sharecodex-server-compose.zip && cd sharecodex-server-compose
cp .env.example .env    # 設定 POSTGRES_PASSWORD、PUBLIC_URL 與 ADMIN_PASSWORD
docker compose up -d
```

`PUBLIC_URL` 是成員連到 server 的網址，會出現在加入連結裡。升級時，把 `.env` 的 `SHARECODEX_VERSION`
設為新版本（或改用新版 bundle），再執行一次 `docker compose up -d`。

接著開啟 `PUBLIC_URL/admin/`，用 `ADMIN_PASSWORD` 登入：

| 頁面 | 用途 |
|---|---|
| 總覽 | 所有人 24 小時與 30 天內的用量；每個帳號的額度視窗、使用中的成員、用量圖表、每位成員的分配與依裝置拆分的估計用量，以及依模型（含第三方模型）拆分的用量 |
| 用量 | 24 小時、7 天或 30 天內，依成員、帳號與模型統計的 tokens、請求數與估計費用；點成員可看他依帳號、模型與裝置統計的用量 |
| 成員 | 新增成員、產生一次性加入連結，查看每位成員最後同步時間與 30 天用量，刪除成員及其裝置與用量 |
| 帳號 | 幫帳號命名，拖曳調整管理介面、儀表板與 popup 的帳號順序，設定每位成員的分配權重，刪除帳號及其用量 |
| 裝置 | 查看各裝置登入的帳號、30 天用量與最後同步時間，撤銷裝置 |
| 設定 | 在 `PUBLIC_URL/dashboard` 公開儀表板，或先預覽；已登入的 admin 在公開前也看得到 |

管理登入狀態只存在記憶體，重新啟動 server 後需要重新登入。儀表板公開後，直接開啟 `PUBLIC_URL` 會進入儀表板而非管理介面。

### 架在 Cloudflare Workers

`cloudflare/` 是同一個 server 的 Worker 版本，資料存在 D1，架在 Cloudflare 帳號上，不需要自己的主機。
它從空白開始，不會搬移 Postgres server 的資料。

```bash
cd cloudflare && bun install
bunx wrangler d1 create sharecodex          # 把印出的 database_id 填進 wrangler.toml
bunx wrangler d1 migrations apply sharecodex --remote
bunx wrangler secret put ADMIN_PASSWORD
bun run deploy                              # 先在 wrangler.toml 設定 PUBLIC_URL
```

管理登入是有效 12 小時的簽章 cookie；變更 `ADMIN_PASSWORD` 會讓所有管理員登出。

## 相容性

- **桌面：** macOS（Apple silicon 與 Intel）與 Windows（x64 與 ARM64）
- **命令列：** Linux（x64 與 ARM64），包含只能透過 SSH 使用的主機
- **Agent：** 使用 Claude Pro／Max 訂閱的 Claude Code；使用 ChatGPT 訂閱的 Codex CLI、桌面 app 與 IDE 擴充功能；
  使用 Google 帳號的 Antigravity CLI（`agy`）
- **Server：** 任何 Docker 主機，linux/amd64 或 linux/arm64
- **介面語言：** 英文與繁體中文

轉接到其他廠商模型的用量——透過 gateway 的 Claude Code，或使用第三方 model provider 的 Codex——
不會計入，因為它不消耗共用的訂閱額度。

## 取得 app

macOS，使用 [Homebrew](https://brew.sh)：

```bash
brew install --cask koukeneko/tap/sharecodex
```

Windows，使用 [Scoop](https://scoop.sh)：

```powershell
scoop bucket add koukeneko https://github.com/KoukeNeko/scoop-bucket
scoop install koukeneko/sharecodex
```

沒有 Homebrew 或 Scoop 時，可使用安裝指令稿。它會下載最新版本、檢查 SHA-256，再把 app 安裝到 macOS 的
`/Applications`、把 `sharecodex` 安裝到 Linux 的 `~/.local/bin`，或把 app 安裝到 Windows 的
`%LOCALAPPDATA%\Programs\ShareCodex`。再執行一次即可更新。

```bash
curl -fsSL https://raw.githubusercontent.com/KoukeNeko/ShareCodex/main/install.sh | sh   # macOS、Linux
```

```powershell
irm https://raw.githubusercontent.com/KoukeNeko/ShareCodex/main/install.ps1 | iex       # Windows
```

也可以從[最新 GitHub Release](https://github.com/KoukeNeko/ShareCodex/releases/latest) 下載
`ShareCodex-macos-universal.zip`、`ShareCodex-windows-amd64.zip` 或 `ShareCodex-windows-arm64.zip`。macOS 版以 Developer ID 簽署並經
Apple 公證。app 會檢查 GitHub 是否有新版本並提示；按**更新**會下載、核對 SHA-256 後重新啟動成新版本。
透過 Homebrew 或 Scoop 安裝的 app 則交給它們更新。

### 更新

macOS：先更新 tap，否則 Homebrew 可能還看不到新版本。

```bash
brew update
brew upgrade --cask sharecodex
```

Windows：先從系統匣圖示結束 ShareCodex，Windows 無法替換執行中的 app。

```powershell
scoop update
scoop update sharecodex
```

第一行更新 bucket，第二行安裝新版本。用安裝指令稿安裝的，改為再執行一次指令稿。設定、加入狀態與 statusLine 擷取都會保留。

### Linux 與 SSH 主機

Linux 沒有系統匣 app，改由 `sharecodex` 指令在背景執行相同的 agent。透過 SSH 使用的主機上的用量，
會和你其他電腦的用量一起算在你名下。

```bash
brew install koukeneko/tap/sharecodex-cli                # Linux 上的 Homebrew
sharecodex join 'https://sharecodex.example.com/join/…'  # 在 Mac 的「設定 › 新增裝置」取得
sharecodex claude-login                                  # Claude 額度，給沒在這台登入的帳號
sharecodex statusline-capture on                         # 從 Claude Code 工作階段讀取 Claude 額度
sharecodex autostart on                                  # systemd 使用者服務
loginctl enable-linger                                   # 登出後繼續執行
sharecodex status
```

沒有 Homebrew 時，使用上面的安裝指令稿，或從[最新 GitHub Release](https://github.com/KoukeNeko/ShareCodex/releases/latest) 下載
`sharecodex-linux-amd64.tar.gz` 或 `sharecodex-linux-arm64.tar.gz`，把 `sharecodex` 放到 `PATH` 中，例如
`~/.local/bin`。SSH 工作階段通常沒有 keyring，因此 device token 存在
`~/.config/ShareCodex`，權限僅限本人讀寫。`autostart on` 會把目前的 `PATH` 寫進服務，讓它找得到
`claude` 與 `codex`；兩者位置改變時請再執行一次。

更新時執行 `brew update && brew upgrade sharecodex-cli`（或再執行一次安裝指令稿，或替換執行檔），再執行 `sharecodex autostart on`
重新啟動服務。

---

## 技術參考

### 用量如何計算

- **Claude Code**：讀取 `~/.claude/projects/**/*.jsonl` transcript。每個回應以 message ID 與
  request ID 只算一次，output 取最大值（串流中的前幾行是部分值）。恢復的 session 把先前的請求複製到新檔案時，
  也只算一次。
- **Codex**：讀取 `~/.codex/sessions` 與 `archived_sessions` 的 rollout。有逐次請求紀錄時直接使用；
  舊格式改用累計值的差額。
- **Antigravity**：讀取 `agy` 的 SQLite 對話資料庫 `~/.gemini/antigravity-cli/conversations/*.db`。
  每個完成的請求從其生成 metadata 讀取 token 數，每個對話步驟只算一次；失敗的請求沒有 token 數，會略過。
  不讀取 prompt 與回應內容。
- **額度**：Codex 的額度視窗來自 rollout 與 `codex app-server`；Claude 的來自 statusLine 輸入（由 app
  透過一個小 shim 擷取），以及 Anthropic 的 usage endpoint（用 Claude Code 自己的登入資訊，以及在
  ShareCodex 新增的帳號讀取）。後者不需要 session，因此只在 Claude Desktop 使用的帳號也能取得額度。
  Antigravity 的額度來自 Google 的 Cloud Code endpoint，用 `agy` 自己的登入資訊讀取。
- **Claude Desktop**：Code 分頁寫入同一份 transcript；Cowork 則存在 Desktop 的
  `local-agent-mode-sessions` 下。Desktop 的登入與 `claude` CLI 分開，因此它的用量依存放 session
  metadata 的資料夾（`claude-code-sessions/<帳號>/<組織>`）對應到組織。Desktop 也會列出在終端機啟動的
  session，這些仍算在 CLI 的帳號。metadata 已刪除的 session，以及設定為第三方推論的 Desktop，都不計入。
- **帳號**：其他事件對應到該裝置當下登入的帳號。

### 占比如何估算

每位成員的分配為 `權重 ÷ 該帳號所有成員權重總和`。預設權重都是 1；權重 0 表示不分配，但保留用量紀錄。

provider 只回報整個帳號用了幾 %。每個人——以及每個模型——的部分，依同一視窗內的 API 等價成本比例估算，
因此一律標示「估計」。`internal/attribution/pricing.json` 的價格只用來決定模型之間的相對權重，不代表實際帳單。

### 開發

需要 Go 1.27、Node 24、pnpm 與 Wails CLI
（`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0-beta.25`）。

```bash
go test ./...                     # server 整合測試需另設 TEST_DATABASE_URL
wails3 task dev                   # 開發模式執行桌面 app
wails3 task package VERSION=0.1.0 # 打包（macOS 產生 bin/ShareCodex.app）
go run . scan                     # 印出本機每日 token 用量，不寫入資料庫
```

`SHARECODEX_HOME` 可以指定另一個資料目錄，方便在同一台電腦模擬多台裝置。若要從原始碼建置 server，
在 `deploy/` 執行 `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`。

相依方向只能往內：

```
domain  ←  provider adapters  ←  client / server  ←  Wails / HTTP / SQL / OS
```

`internal/account`、`identity`、`usage`、`quota`、`attribution` 不可以依賴儲存、網路、桌面框架或
provider 程式碼，由 `internal/architecture_test.go` 檢查。設計與驗證紀錄見 [docs/plan.md](docs/plan.md)
與 [docs/spikes.md](docs/spikes.md)。

### 發佈

推送 `v*` tag 會觸發 `.github/workflows/release.yml`，產生 macOS universal `.app`、x64 與 ARM64 的 Windows `.exe`、
Linux CLI 與 server binary、Docker Compose bundle，把 server 映像檔推送到 `ghcr.io/koukeneko/sharecodex-server`，
並建立附 `SHA256SUMS` 的 GitHub Release。接著執行 `.github/workflows/packages.yml`，更新
[KoukeNeko/homebrew-tap](https://github.com/KoukeNeko/homebrew-tap) 的 cask、Linux formula（`sharecodex-cli`），以及
[KoukeNeko/scoop-bucket](https://github.com/KoukeNeko/scoop-bucket) 的 manifest；也可以手動執行來補發某個 release。

`install.sh` 與 `install.ps1` 依檔名下載 release 檔案，並以 `SHA256SUMS` 驗證，因此更改檔名會讓它們失效。

簽署在設定對應的 repository secrets 後才會執行；沒有設定時，macOS 版只有 ad-hoc 簽署，
第一次開啟需在「系統設定 › 隱私權與安全性」允許。

| Secret | 用途 |
|---|---|
| `MACOS_CERTIFICATE_P12_BASE64`（base64 編碼的 `.p12`，內含 Developer ID Application 憑證與私鑰）、`MACOS_CERT_PASSWORD` | Developer ID 簽署 |
| `ASC_KEY_P8_BASE64`（base64 編碼的 App Store Connect API 金鑰 `.p8`）、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER_ID` | 公證 |
| `WINDOWS_CERT_PFX`（base64）、`WINDOWS_CERT_PASSWORD` | Windows 程式碼簽章 |
| `HOMEBREW_TAP_TOKEN`、`SCOOP_BUCKET_TOKEN`（對 tap 與 bucket 具 Contents 讀寫權限的 fine-grained token） | 發佈套件；必要 |

<p>
  <a href="https://github.com/KoukeNeko/ShareCodex/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/KoukeNeko/ShareCodex/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI"></a>
  <img alt="Go" src="https://img.shields.io/badge/GO-1.27-00ADD8?style=for-the-badge&logo=go&logoColor=white">
  <img alt="Wails" src="https://img.shields.io/badge/WAILS-v3-DF0000?style=for-the-badge">
  <img alt="Svelte" src="https://img.shields.io/badge/SVELTE-5-FF3E00?style=for-the-badge&logo=svelte&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/POSTGRESQL-17-4169E1?style=for-the-badge&logo=postgresql&logoColor=white">
</p>

## 支持

如果 ShareCodex 對你有幫助，可以支持開發：

<a href="https://buymeacoffee.com/doershing"><img alt="Buy Me a Coffee" src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-doershing-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black"></a>
