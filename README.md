# OpenCanon

**[繁體中文](README.md) | [English](README.en.md)**

人人可執行的 canon brain。線上版本：https://opencanon.dawnstudio.app/
創立 brief（目標、命名決定、首個 slice 規格、roadmap）：[BRIEF.md](BRIEF.md)

狀態：第 10 步已上線，即 inbox 審閱：`opencanon inbox <inbox> [--unpromoted] [--to <target-id>]` 列出每個已 capture 的項目（at、12-hex ref、標題、tag），並就每個已登記 target 顯示其 promotion 狀態，包括 ledger（由 event note 引用）及 journal（由卡片 `ref` 引用）。狀態於每次執行時，經同一 client 從 target 推導：無隊列、無儲存狀態、無 inbox 標記。inbox 或 target 損壞時 exit 1，絕不顯示為「unpromoted」。較早前：第 9 步已上線，即 promote 至 Dawn Progress Journal：`opencanon promote <inbox> <hash> --to <journal-id> --cat … --img … --url …` 準備一則 journal entry，並由該 entry 印出三個 face（dawn-studio `changelog.html` 內的卡片、feed item、`changelog.md` 段落），事先檢查圖片及連結均為 200，另附 dawn-studio 自家的 gate；OpenCanon 不寫入任何內容。第 8 步，promote：`opencanon promote <inbox> <hash> --to <canon-id>` 為一個 inbox 項目準備對 Dawn canon 檔案的改動（首個 target：dawn-ai rule ledger，以其自有格式寫成 `stated` event），並印出該 repo 自家的 gate 指令；OpenCanon 不寫入任何內容，由 owner 落實。第 7 步，AI agent 可以提議 capture，但絕不能落實：本機 stdio MCP server（`opencanon mcp`）設有 `propose_capture`，回傳 diff 及供 owner 使用的確切 CLI 指令，絕不回傳 approval token；由 owner 經 CLI 套用。第 6 步，首次寫入，受 gate 把關且只限本機：`opencanon capture <inbox> "text"` 作出提議（dry run，不寫入），`--apply <token>` 將一行去重後的內容寫入 owner 的 inbox；公開頁面及 `/mcp` 均無寫入路徑。第 5 步，在 owner 的電腦上，CLI 及本機 stdio MCP server（`opencanon mcp`）亦經同一 client 讀取私有來源（Dawn rule ledger，離線，取自本機檔案）；公開頁面及 `/mcp` 無法觸及。第 4 步：同一 read client 現有 CLI（`npx github:hectorchanht/opencanon`）及遠端唯讀 MCP server（`https://opencanon.dawnstudio.app/mcp`）。第 3 步將 client 製成單一、有版本的 package，任何 Dawn 網站均可 import（OpenVehicle 是首個經它讀取的 sibling）；它讀取兩個公開 Dawn 來源，而頁面自身的狀態來自 product registry，並非 hard-code 文字。

## CLI
```sh
npx github:hectorchanht/opencanon read registry      # 所有 Dawn 產品，live
npx github:hectorchanht/opencanon read journal       # Progress Journal 的 entry 數量 + 最新 entry
npx github:hectorchanht/opencanon product opencanon  # 單一產品 + 其狀態的意義
npx github:hectorchanht/opencanon sources            # 各來源及其 URL
```
輸出 JSON。Exit 0 = 讀取成功 · 1 = 讀取失敗或無此產品（印出 error，絕不輸出過時或虛構的值）· 2 = 用法錯誤。`OPENCANON_TIMEOUT_MS` 設定讀取 timeout（預設 8000）。

## 私有來源（只限本機、唯讀、離線）
在自己電腦的 `~/.config/opencanon/sources.json` 登記（絕不放入本 repo；`OPENCANON_CONFIG` 可指向其他位置）：
```json
{ "sources": { "dawn-ledger": { "path": "~/repos/dawn-ai/ledger/rule-ledger.jsonl", "format": "ledger", "owner": "hectorchanht/dawn-ai" } } }
```
格式：`journal`、`registry`、`ledger`（JSONL event，含 `ts`、`rule_id`、`event` → 數量 + 最新 event id；絕不回傳 note）、`inbox`（第 6 步的 capture → 數量、hash、tag、最新 id；絕不回傳文字）。之後 `opencanon read dawn-ledger`（結果帶有 `private: true`）及 `opencanon sources` 便會列出它。檔案不存在、無法讀取、格式改變或 config 損壞 → exit 1 並附 error。stdio 上的本機 MCP server 同時提供公開 + 私有來源：`claude mcp add opencanon-local -- node <path-to>/opencanon/bin/opencanon.js mcp`。公開的 `/mcp` 絕不載入此 config；在該處查詢私有 id，只會得到「unknown source」（由 CI 作 live 檢查）。

## Capture（只限本機、受 gate 把關）
將一個私有來源標示為 capture target：格式為 `inbox`，設定 `"capture": true`，並位於任何 git repo 之外：
```json
{ "sources": { "inbox": { "path": "~/.local/share/opencanon/inbox.jsonl", "format": "inbox", "capture": true } } }
```
```sh
opencanon capture inbox "Read the WAL paper #storage https://example.org/wal"   # dry run：提議 + approval token，不寫入
opencanon capture inbox --apply <token> "Read the WAL paper #storage https://example.org/wal"   # 附加一行
echo "a note" | opencanon capture inbox -                                       # 由 stdin 輸入原始項目
```
capture → distill → enrich（標題、#tag、連結、去重 hash，全部顯示）→ 對照 inbox 去重（文字相同 = 同一 capture：`verdict: "duplicate"`，不寫入）→ gate（token 只涵蓋該 entry 本身及當時的 inbox；其他一概拒絕）。Exit 0 = 已顯示提議、已寫入，或早已存在 · 1 = 被拒或失敗，未寫入任何內容 · 2 = 用法錯誤。`opencanon read inbox` 回傳數量及 id，絕不回傳文字。沒有任何 MCP server 設有寫入 tool。第 7 步：設定 capture target 後，本機 stdio MCP 亦會列出 `propose_capture({ target, text })`，採用同一 pipeline，回傳 `{ verdict, entry, diff, owner }`，其中 `owner` 是已作 shell quote 的 CLI 指令（`opencanon capture inbox '…'`），owner 執行後可看到同一 diff 及其 token；它絕不回傳 token，亦絕不寫入（亦無 pending store：提議由 inbox 重新推導）。公開的 `/mcp` 沒有此 tool。

## Promote（只限本機，只作準備，絕不寫入）
將 canon 檔案登記為私有來源（它必須位於其 git repo 之內，因為落實改動者是該 repo 的 gate）：
```json
{ "sources": { "dawn-ledger": { "path": "~/repos/dawn-ai/ledger/rule-ledger.jsonl", "format": "ledger", "owner": "hectorchanht/dawn-ai" } } }
```
```sh
opencanon promote inbox 3f9a1c2b --to dawn-ledger                           # 項目 hash 的 8 個或以上 hex 字元，或完整 sha256:<hex>
opencanon promote inbox 3f9a1c2b --to dawn-ledger --rule-id my-rule --scope "all Dawn products"
```
印出 `{ verdict, entry, repo, file, change: { event, line, diff }, gate: { cwd, steps, script } }`：採用 target 自有格式的改動（ledger `stated` event：America/Edmonton 的 `ts`、由標題產生的 kebab `rule_id`、`scope`，以及引述該項目並引用 `opencanon:sha256:<hash>` 的 `note`），以及 target repo 自家的 gate：`git pull --ff-only` → 附加該一行 → 經 client 讀回 → 只對該檔案 `git commit` → `git push`（dawn-ai：DONE == PUSHED）。由 owner 執行 `gate.script`；OpenCanon 在任何地方均不寫入。再次 promote 同一項目時，會讀取 target 並回覆 `verdict: "already-promoted"`；target 以外不留任何記錄（無隊列、無 inbox 標記）。以下情況以 exit 1 拒絕（不寫入）：hash 不明或有歧義、target 為公開或不明、來源沒有 promotion 格式、target 位於任何 git repo 之外、inbox 或 ledger 損壞、`rule_id` 重複使用。沒有任何 MCP surface 可以 promote。

### 寫入 Dawn Progress Journal（第 9 步）
登記 dawn-studio 的 `changelog.html`（其 sibling `changelog/feed.xml` 及 `changelog.md` 會一併讀取）：
```json
{ "sources": { "dawn-journal": { "path": "~/repos/dawn-studio/changelog.html", "format": "journal-cards", "owner": "hectorchanht/dawn-studio" } } }
```
```sh
opencanon promote inbox 3f9a1c2b --to dawn-journal --cat infra --tag "OpenCanon 正典" \
  --title-zh "…" --text-zh "…" --img https://opencanon.dawnstudio.app/og.png --fit cover \
  --url https://opencanon.dawnstudio.app/ --link-en "Open OpenCanon" --link-zh "開 OpenCanon"
  # 可選：--title-en / --text-en（預設：項目首行／其餘內容）--slug --date YYYY-MM-DD
```
印出 `{ verdict, entry, repo, file, checked, change: { entry, faces: { card, item, section }, ops, diff }, gate }`。單一 entry（Playbook「Entry format」，另加 `"ref": "opencanon:sha256:<hash>"`）按各檔案自有版面產生全部三個 face。`img`（須為 `image/*`）及 `url` 必須先回應 HTTP 200。Gate：在 `main` 上 → `git pull --ff-only` → 以一個 `python3` 步驟將 entry 插入全部三個檔案（若已被引用則拒絕）→ 經 client 讀回（三個 face 一致，且此 entry 在最上）→ `python3 .github/dawn-gate/check.py .` → commit 該三個檔案 → `git push`（= deploy）→ live 執行 `opencanon read journal`。以下情況以 exit 1 拒絕（不寫入）：項目欠缺某欄位而 flag 亦未提供、img/url 非 200、標題為 hash／版本號、中文欄位沒有中文、`--cat`/`--fit` 錯誤、slug 重複使用、日期早於最新 entry、journal 的三個 face 本已不一致、journal 或 inbox 損壞。不開 draft PR（dawn-studio 以 push `main` 發佈；此做法未獲批准）。

### Inbox 審閱（第 10 步）
```sh
opencanon inbox inbox                         # 每個項目 × 每個已登記 target（ledger、journal-cards），最新者在前
opencanon inbox inbox --unpromoted            # 積壓項目：未有任何 target 引用
opencanon inbox inbox --to dawn-journal       # 只對照單一 target（可與 --unpromoted 並用）
```
印出 `{ inbox, filter, count, shown, targets: [{ id, format, path, cites }], items: [{ at, hash, ref, title, tags, promoted: { <target>: bool }, unpromoted }] }`。`ref` 為 hash 的首 12 個 hex，可直接傳入 `opencanon promote`。狀態於每次執行時從 target 重新推導（ledger event 的 note 或 journal 卡片的 `ref` 引用 `opencanon:sha256:<hash>`）；不儲存，亦不標記。只作讀取；inbox 或任何相關 target 損壞時 exit 1（損壞的 target 絕不報告為「unpromoted」），用法錯誤則為 2。只限 CLI：兩個 MCP server 均不列出它。

## MCP（遠端、唯讀）
`https://opencanon.dawnstudio.app/mcp`：Streamable HTTP、stateless、JSON 回應（只限 POST，無 SSE）。Tool：
- `read_source({ id: "journal" | "registry" })` → client 的 `read(id)` 結果。
- `get_product({ slug })` → `{ ok, slug, url, fetchedAt, product, statusMeaning }`。
讀取失敗或 slug 不明時，回傳 `isError: true` 並附 error，絕不猜測。加入 Claude Code：`claude mcp add --transport http opencanon https://opencanon.dawnstudio.app/mcp`。

## 使用 client（只有一個 client：請 import，切勿複製）
```html
<script src="https://opencanon.dawnstudio.app/v1/canon.js"></script>   <!-- window.OpenCanon -->
<script type="module">
  import { read, product } from 'https://opencanon.dawnstudio.app/v1/canon.mjs';
  const r = await read('registry');                        // 絕不 reject
  if (r.ok) console.log(product(r.value, 'opencanon'));    // 無 entry 即為 null，絕不虛構
  else console.log('unreachable:', r.error);               // 顯示失敗，不帶過時的值
</script>
```
Node / bundler：`npm i github:hectorchanht/opencanon#v1.6.0` → `require('opencanon')` 或 `import { read } from 'opencanon'`。

採用此發佈方式的原因：client 沒有 dependency，亦無 build，故成本最低的單一來源，就是本網站已在提供的 URL（Cloudflare Pages，開放 CORS，每次 push 均 deploy）；git-tag 安裝則涵蓋 Node，無須 registry 帳戶。`/v1/` 只接受與 contract 相容的改動；breaking change 會以 `/v2/` 並列發佈。使用者列於 `test.js`（`CONSUMERS`）；若其中之一不再 import 共用 URL，live run 即 fail。

現有使用者：OpenCanon 自身頁面（`/v1/canon.js`），以及 OpenVehicle（https://openvehicle.dawnstudio.app/ 的 STATUS 卡，其 registry 狀態行 import `/v1/canon.mjs`；自 2026-12-07 起上線，hectorchanht/openvehicle `0039a1e`）。

## 檔案
- `v1/canon.js`：唯讀 store（唯一的 client），包括 canon 來源 registry 及 `read(id)`。無 build，無 dependency。Classic script → `globalThis.OpenCanon`；CommonJS → `module.exports`。
- `v1/canon.mjs`：ES module 介面，import `./canon.js` 並 re-export（沒有第二份邏輯）。
- `bin/opencanon.js`：CLI（`package.json` `bin`），為 `v1/canon.js` 的薄 wrapper。
- `surfaces/mcp.js`：MCP server 邏輯（JSON-RPC、tool、HTTP handler），為 `v1/canon.js` 的薄 wrapper；此處的 `getProduct` 是 CLI 與 MCP 共用的唯一產品答案。
- `surfaces/promote.js`：只限 Node、唯讀（第 8–9 步），準備 promotion，即 target 格式的改動 + 該 repo 的 gate 指令；adapter 為 `ledger` 及 `journal-cards`（後者唯一的網絡用途是 img/url 的 200 檢查）。只由 CLI 載入。
- `surfaces/inbox.js`：只限 Node、唯讀（第 10 步），即 inbox 審閱：每個項目 × 每個已登記的 promotion target，是否已引用於每次執行時經 client 推導（`inboxItems`、`ledgerIndex`、`journalIndex`）；只限 CLI。
- `surfaces/repo.js`：`gitRoot` + shell quoting，由 `write.js` 及 `promote.js` 共用。
- `surfaces/local.js`：只限 Node，載入 owner 的私有來源清單（本機 config），並提供 stdio MCP（`opencanon mcp`），包括 `propose_capture`（只呼叫 `write.js` 的 `propose()`，絕不呼叫 `capture()`）；不含 parser。公開的 `/mcp` 絕不載入它。
- `functions/mcp.js`：Cloudflare Pages Function，由 `surfaces/mcp.js` 提供 `/mcp`（與頁面同一 deploy）。
- `functions/_middleware.js` → `surfaces/ratelimit.js`：對每個 Pages Function（現時為 `/mcp`）作 rate limit：每個 client IP（`CF-Connecting-IP`）每分鐘 60 個 request，第 61 個回應 HTTP 429，附 JSON-RPC error body（`error.data.status: 429`、`retryAfter`）及 `Retry-After`；獲放行的回應帶有 `x-ratelimit-limit` / `x-ratelimit-remaining`。與 Dawn limiter（clipbin `functions/_lib.js`）同為 fixed-window 形式，但不用 D1（`/mcp` 為唯讀：每次呼叫寫入 D1，只會平白增加成本及 state）。共兩層：每個 Workers isolate 的記憶體內計數，另加經 Cache API（`caches.default`，無須 binding）由各 isolate 共用的逐 edge 計數；live 環境中一個 edge 會執行多個 isolate，單靠記憶體曾放行 72 次呼叫。Cache 出錯時 fallback 至記憶體，絕不變成無限制。局限：共用計數為先讀後寫（並發 burst 可能略為少計），且逐 colo 計算，並非全球；被擋的呼叫仍算一次 Function invocation，故全球 quota 的防線是 Cloudflare zone rate-limiting rule（在 owner 的 dashboard）。
- `package.json`：供 `require` / `import` `opencanon` 的 `exports` map（從 GitHub 安裝；`private`，絕不發佈至 npm registry）。
- `_redirects`：舊 `/canon.js` → `/v1/canon.js`（301）。
  來源 #1：Dawn Progress Journal（`https://dawnstudio.app/changelog.md`）。
  來源 #2：Dawn product registry（`https://dawnstudio.app/products.json`），使用 `read('registry')`、`product(value, slug)`。OpenCanon 不持有兩者的副本。
- `index.html`：頁面（EN / 繁中）。hero 狀態及 Status 卡每次載入均讀取 OpenCanon 自身的 registry entry；「Live from the canon」卡讀取 journal。
- `test.js`：`node test.js`（離線 seam）· `node test.js --live`（另讀取真正來源）。CI 於每次 push 及每日執行 `--live --wait-deploy`：等待該次 push 上線，檢查已發佈的 `/v1/` 檔案 == repo，將其 import（script + ES module）並經它們讀取 registry，再檢查每個 sibling 使用者仍 import 共用 URL。

## 測試所強制的規則
- `read()` 絕不 reject，亦絕不虛構：失敗即為 `{ ok:false, error }`，頁面會如實顯示，不帶過時的值。
- 來源格式一旦改變，各 parser 即 throw（registry：非 JSON、欠缺欄位、狀態不明、slug 重複），因此 live CI run 會轉 red，而非卡片變空白。
- 若 registry 失去 OpenCanon 自身的 entry，live run 亦會 fail。
- 此 slice 的 store 不提供寫入 API；MCP server 沒有寫入 tool。
- 私有來源：讀取檔案的每條失敗路徑均為 `ok:false`；私有讀取不使用網絡（fetch 已 stub 為 throw）；公開的 `/mcp` 既不列出亦不讀取私有 id，即使其 env 內有該 config，而公開路徑絕不載入 `fs` 或 `surfaces/local.js`；live 環境中，已 deploy 的 `/mcp` 對 `dawn-ledger` 回覆「unknown source」。
- CLI 在每條失敗路徑（HTTP error、fetch throw、格式改變、timeout、無此產品）均以 exit 1 附 error 結束；MCP tool 在相同路徑回覆 `isError`。兩者均經 `v1/canon.js` 讀取，不含 parser。
- Rate limit（離線）：經 middleware 串接至真正的 `/mcp` handler：第 1–60 個 request 通過，第 61 個為 429，附 JSON body + `Retry-After` + CORS；另一 IP 有自己的 bucket；OPTIONS 不計算；window 於 60 s 後重開；61 次呼叫分散於兩個共用同一 cache 的 isolate → 429；cache 出錯時仍以記憶體限制；沒有 IP header 時仍有限制（共用 bucket）；key store 保持有界；`functions/` 下的新檔案在納入測試之前，會令 suite fail。
- Live（CI，push + 每日）：已 deploy 的 `/mcp` 帶有 `x-ratelimit-limit: 60`（在 limiter 之後執行），提供已 push 的 commit，並回應 `tools/list` + `tools/call`；CLI 及 `npx github:hectorchanht/opencanon`（乾淨 cache，必須安裝已 push 的 commit）讀取真正 registry。
- Inbox 審閱（第 10 步）：項目 × target matrix 在 fixture 上完全準確（只在 ledger、只在 journal、兩者皆有、兩者皆無）；inbox 或相關 target 損壞 → exit 1 且不列出項目，絕不顯示「unpromoted」；每個 fixture 檔案的 byte snapshot 均無改變；新增 promotion adapter 而沒有 review index，會令 suite fail；沒有任何 MCP surface 列出它，公開 `/mcp` 的 `tools/list` 仍為 `read_source` + `get_product`。
- 頁面每個 string 均有 EN 及 繁中；靜態文字與 EN 相符；STATUS 連結至 brief。
