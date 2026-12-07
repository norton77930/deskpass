<p align="center">
  <img src="docs/logo.svg" width="64" height="64" alt="Deskpass logo">
</p>

<h1 align="center">Deskpass</h1>

<h3 align="center">AI 碰你的 App 之前,先問過你。</h3>

<p align="center">
  Windows 上的 computer use MCP server。每個 App 都要你點頭,<br>
  AI 在背景做事,按 Ctrl+Alt+Esc 就停。
</p>

<p align="center">
  <img src="docs/media/readme-approve-zh-TW.gif" width="100%"
    alt="終端機要求開啟深色模式;「Deskpass:核准操作 App」視窗詢問是否允許「設定」,按鈕有永遠允許、本次允許與拒絕;按下本次允許後,設定裡的深色模式打開">
</p>

<p align="center"><sub>用 Deskpass 對話框的真實文字做成的動畫,不是螢幕錄影:agent 要用「設定」,按「本次允許」放行,深色模式就打開了。</sub></p>

<table align="center">
  <tr>
    <td align="center" width="220"><h2>21</h2>個 MCP 工具<br><sub>UI 樹、點擊、打字、讀文字、等待、批次</sub></td>
    <td align="center" width="220"><h2>每個</h2>App 都先問你<br><sub>沒有回答就視為拒絕</sub></td>
    <td align="center" width="220"><h2>0</h2>系統管理員權限<br><sub>裝在使用者帳號下,不需建置工具</sub></td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/norton77930/deskpass/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/norton77930/deskpass/ci.yml?branch=master&style=flat-square&labelColor=16181d&label=CI" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square&labelColor=16181d" alt="MIT 授權"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%C2%B7%2011-2ea44f?style=flat-square&labelColor=16181d" alt="平台:Windows 10 與 11">
</p>

<p align="center">
  <a href="#安裝"><b>安裝</b></a> · <a href="#每個-app-都先問過你">核准怎麼運作</a> · <a href="#為什麼不用截圖加座標點擊的-computer-use">比較</a> · <a href="#運作方式">運作方式</a> · <a href="#證據">證據</a> · <a href="README.md">English</a>
</p>

## 每個 App 都先問過你

AI 第一次要用某個 App 時,Deskpass 會跳出視窗問你,沒有回答就視為拒絕。「本次允許」只到
這個 session 結束;「永遠允許」只對有簽章的 App 提供,可以在設定網頁撤銷。終端機、登錄
編輯程式、工作管理員與 UAC 視窗一律封鎖;瀏覽器、郵件、檔案總管與密碼管理工具每個 session
都要問。會影響 App 以外的組合鍵,例如任何含 Win 鍵的組合、`alt+f4` 或 `alt+tab`,要另外同意。

## 在背景做事,你照常打字

<p align="center">
  <img src="docs/media/readme-background-zh-TW.gif" width="100%"
    alt="使用者在一個視窗繼續打週會備忘,旁邊的設定在「AI 正在操作」提示下逐一切換開關;使用者的滑鼠游標停在原地沒被動到">
</p>

按鈕、核取方塊、清單與欄位的動作以及捲動,都經 UI Automation 完成,不把視窗帶到前面,也
不移動你的游標。每個動作前,Deskpass 先等你的鍵盤停 0.3 秒;App 還是搶走前景時,立刻還給
你。背景做不到的動作會被拒絕(`background_unavailable`),不會悄悄佔走你的畫面。

## 讀 UI 樹而不是猜像素

<p align="center">
  <img src="docs/media/readme-uitree-zh-TW.gif" width="100%"
    alt="左邊的準星在截圖上約 812, 344 處猶豫;右邊的 UI 樹列出 Button Open 與 Button Save,第 12 號元素反白,click 12 成功">
</p>

`computer_get_ui_tree` 列出視窗的控制項,附上編號、角色、值與狀態。AI 依編號點擊元素並讀回
新狀態,`computer_set_value` 一次寫入整個欄位並確認,`computer_read_text` 不靠截圖就能讀
文字。網頁內容與畫布仍然可以用截圖與放大處理。

## Ctrl+Alt+Esc 隨時喊停

<p align="center">
  <img src="docs/media/readme-stop-zh-TW.gif" width="100%"
    alt="按下 Ctrl、Alt 與 Esc;「AI 正在操作」的外框消失,終端機顯示 stopped_by_user 與「你已停止」">
</p>

實體的 Ctrl+Alt+Esc 任何時候、在任何 App 裡都能停止 AI;AI 在前景操作時,單按 Esc 也可以。
AI 自己送出的按鍵不算。停止之後,Deskpass 會先問你,AI 才能繼續。

34 秒看懂整個概念:

https://github.com/user-attachments/assets/3af6d968-6e7e-4693-b9d5-140efb5f72a3

## 為什麼不用截圖加座標點擊的 computer use?

讓模型使用桌面的常見做法,是給它一張截圖,讓它用真的滑鼠和鍵盤點擊像素座標。
這對任何畫在螢幕上的東西都有效,Deskpass 也保留這個做法,專門處理那些情況。它做不到
的是告訴模型某個控制項是什麼,或在模型做事時把桌面留給你。

| 情境 | 截圖加座標 | Deskpass |
| :--- | :--- | :--- |
| 目標是密集視窗裡的小按鈕 | 模型在縮小過的圖上估一個像素位置,可能點偏 | 模型讀視窗的 UI 樹,依編號點那個元素 |
| 截圖之後視窗改了大小 | 舊圖上的座標會落到別的地方 | 元素動作不靠座標;來自改大小之前那張截圖的座標會被拒絕(`stale_screenshot`),什麼都不送 |
| 模型要知道控制項的狀態 | 從像素判斷核取方塊有沒有勾、清單有沒有展開 | 樹會列出值與狀態(開、關、展開、焦點、停用),動作完成後讀回新狀態 |
| 模型要在文字欄位填字 | 一個鍵一個鍵打,跟著 App 的速度,輸入法可能組字或卡住字 | `computer_set_value` 經 UI Automation 一次寫入整段值,並讀回確認 |
| AI 做事時你繼續用電腦 | 每次點擊都要把視窗帶到前面,游標也被移走 | 按鈕、核取方塊、清單與欄位的動作以及捲動都在背景完成;App 搶走前景時立刻還給你,背景做不到的動作會被拒絕(`background_unavailable`),不會悄悄佔走你的畫面 |

截圖仍然在:`computer_screenshot` 與 `computer_zoom` 處理樹涵蓋不到的地方,例如網頁內容與畫布。

## 安裝

你需要 Windows 10(2004 以上)或 Windows 11,以及 [Node.js](https://nodejs.org/) 22
以上。不需要系統管理員權限,也不需要建置工具。

1. 從 [GitHub Releases](https://github.com/norton77930/deskpass/releases) 下載
   `deskpass-<版本>.zip`。
2. 用 release 說明裡的 SHA-256 檢查它:

   ```powershell
   Get-FileHash .\deskpass-0.4.0.zip -Algorithm SHA256
   ```

   Release 由 [Release workflow](.github/workflows/release.yml) 從打了 tag 的原始碼
   建置,並附有簽署過的建置來源證明(build provenance)。裝了
   [GitHub CLI](https://cli.github.com/) 的話,可以確認 zip 就是它建置的那一份:
   `gh attestation verify deskpass-0.4.0.zip --repo norton77930/deskpass`。

3. 解壓縮 zip,在解壓縮出來的資料夾開 PowerShell,執行:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

安裝腳本把 Deskpass 複製到 `%LOCALAPPDATA%\Programs\Deskpass`;PATH 上找得到 `claude`
時在 Claude Code 註冊;建立開始功能表捷徑「Deskpass 設定」;並印出這台電腦的 MCP server
定義、複製到剪貼簿,給其他 client 使用(見 [MCP client 設定](#mcp-client-設定))。完成後
重新啟動你的 AI client。

<details>
<summary><b>Agent skill、SmartScreen、介面語言與解除安裝</b></summary>

**Agent skill:** 安裝腳本也會裝上 `deskpass` skill。它是一份簡短的指引,教 AI 把這些工具用好
(先讀 UI 樹再截圖、在背景對元素操作、把幾個步驟合成一批並等條件成立、用讀文字取代截圖、
依錯誤碼恢復)。

- **放在哪裡。** 安裝資料夾 `%LOCALAPPDATA%\Programs\Deskpass\skills\deskpass` 一定會留一份,
  安裝結束時會印出它的路徑。有 Claude Code 時(它的設定資料夾存在,或 PATH 上有 `claude`),
  另一份放到 `<設定資料夾>\skills\deskpass`。設定資料夾是 `CLAUDE_CONFIG_DIR`(有設的話),
  否則是 `%USERPROFILE%\.claude`;它必須是完整路徑(相對路徑不會被採用,也不會改用預設值;安裝程式會說 `CLAUDE_CONFIG_DIR` 不是完整路徑)。
- **升級。** Claude Code 那一份帶有標記檔 `.deskpass-skill.json`。有標記的資料夾,下次安裝時
  整個替換成新版,舊版的檔案不會留下。
- **你自己建的資料夾。** 那個位置上沒有標記的 `deskpass` 資料夾(或是 junction、符號連結),
  永遠不會被覆蓋或刪除:安裝腳本
  會顯示警告、不為 Claude Code 安裝 skill,其餘的安裝照常完成。把你的資料夾改名或移走,再執行
  一次 `install.ps1` 就會裝上。
- **沒有 Claude Code。** skill 這一步會跳過,不算錯誤。安裝資料夾裡那一份仍然在:給其他 AI
  client 用的話,把那個資料夾(`SKILL.md` 與 `references\`)複製到該 client 的 skills 資料夾。
  release zip 裡也有同樣的檔案,放在 `skills\deskpass`。

**SmartScreen:** helper 與腳本都沒有程式碼簽章。`install.ps1` 會替安裝好的檔案解除「從網路
下載」的標記,所以 SmartScreen 通常不會出聲;如果它還是警告,先確認 zip 與公布的 SHA-256
相符,再按「其他資訊」→「仍要執行」。防毒軟體或公司政策擋下 `deskpass-helper.exe` 時,請
找公司 IT,不要自己關掉防護。

介面(核准對話框、角落提示、設定網頁與安裝腳本)跟著 Windows 介面語言:zh-TW、zh-HK、
zh-MO 或任何 zh-Hant 語言時是繁體中文,其他是英文。把環境變數 `DESKPASS_LANG` 設成 `en`
或 `zh-TW` 可以指定。

解除安裝:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Deskpass\uninstall.ps1"
```

`%LOCALAPPDATA%\deskpass` 裡的設定與日誌會保留,加上 `-RemoveData` 才一起刪。就算加了
`-RemoveData`,登錄機碼 `HKCU\Software\Deskpass\UnlockFloor`(Windows Terminal 解除紀錄的防回復
底線)也會刻意保留,解除安裝腳本會說明怎麼自己刪:
`reg delete "HKCU\Software\Deskpass\UnlockFloor" /f`。Claude Code 設定
資料夾裡的 skill 只有帶 Deskpass 標記時才會移除,找的規則和安裝時相同(所以安裝之後如果
`CLAUDE_CONFIG_DIR` 變了,舊位置的那一份會留著);沒有標記的資料夾會保留,並說明原因。其他
skill 與該資料夾裡的其他東西都不會動。安裝資料夾裡的那一份隨程式檔一起刪除。

</details>

## 運作方式

Deskpass 分成兩個行程。Node.js 的 MCP server 負責所有政策判斷:核准、風險等級、單一
操作者鎖、停止狀態、截圖縮放與動作日誌。Rust helper 只執行交代給它的 Win32 工作:擷取
視窗、UI Automation、輸入、邊框與角落提示、核准對話框,以及停止鍵。

<details>
<summary><b>每個機制的細節</b>:核准、Windows Terminal 解除封鎖、UI 樹、讀文字、等待、背景操作、停止鍵、組合鍵同意、<code>action_id</code>、日誌</summary>

- **逐 App 核准。** AI 第一次要用某個 App 時會問你。「本次允許」只到這個 session 結束;
  「永遠允許」只對有簽章的 App 提供,記在有簽章保護的授權檔裡。終端機、登錄編輯程式、
  工作管理員與 UAC 視窗一律封鎖;瀏覽器、郵件、檔案總管與密碼管理工具每個 session 都要問。
- **唯一可以由你解除的封鎖:商店版 Windows Terminal。** 如果你要讓 AI 在真的終端機裡測試
  agent,或在錄製示範時替你在 Claude Code 裡打字,可以在設定網頁解除商店版 Windows
  Terminal 的封鎖(只有這一個 App)。Deskpass 會跳出自己的確認視窗,列出風險,你在那裡按
  「允許」才生效,AI 不能替你按。解除後它是高風險:每個 session 都用 Deskpass 自己的對話框
  問你,沒有「永遠允許」,「重新封鎖」立刻生效。風險是真的:AI 能在終端機裡執行任何程式,
  能替終端機裡的 Claude Code 等程式按下權限詢問,終端機輸出的文字也可能誘導 AI。AI 一律
  不能操作承載它自己 AI client 的那個 Windows Terminal;請把 AI client 開在 Terminal App 裡面,
  或改開在別處,例如 VS Code 的終端機。Windows Terminal Preview、免安裝版與其他終端機仍然封鎖。理由與細節見
  [ADR 0004](docs/adr/0004-user-can-unlock-the-store-windows-terminal.md)(英文),步驟見
  [使用手冊](docs/user-guide.zh-TW.md)。
- **先讀 UI 樹。** `computer_get_ui_tree` 列出視窗的控制項並編號;帶 `element_index` 的
  `computer_click`、`computer_element_action` 與 `computer_set_value` 對它們動作。截圖會
  縮到模型的影像預算內,座標再換算回去。大型 App 可以少讀一點:AI 可以傳 `max_depth`
  (1 到 30 層,更深的子元素算進省略數量)和 `interactive_only`(只留有編號、且不只能捲動到可見的元素與它們的
  上層),兩者可單獨用,也可搭配 `query`。要專注在單一窗格時,`root_element_index`(可再帶
  `tree_id`,預設是視窗最新的樹)只讀該元素底下的子樹,該元素算第 0 層,視窗的快顯視窗不會
  納入。這類結果的開頭會說明這不是整棵樹(子樹還會說明是哪個元素的子樹),編號的用法和其他
  樹相同。
- **讀文字。** `computer_read_text` 直接讀 UI 樹裡某個元素的文字,AI 不必從截圖辨識:可以讀
  你選取的文字(`scope: selection`)或全部文字(`scope: document`,預設),最多 `max_chars`
  字(預設與上限都是 20,000)。更長的文字會在那裡切斷並回報 `more: true`,AI 用 `offset`
  接著讀,一段一段讀到 `more` 為 false。核准方式與截圖相同,也不送任何輸入:不動你的剪貼簿、
  前景視窗、滑鼠游標或選取範圍。密碼欄位在讀取之前就會被拒絕;元素沒有文字可讀時會如實說明;
  App 在 3 秒內沒回應就不回傳任何文字(每一段各有 3 秒。文字都從開頭讀起,所以很長的文件越後面
  的段落越慢)。文字放在獨立的區塊,標明是 App 內容、不是你的指令。操作紀錄只記 App、範圍與
  字數,不記文字本身。VS Code 的程式編輯器要把設定 `editor.accessibilitySupport` 設為 `on`
  才會提供文字(預設的 `auto` 對 Deskpass 來說仍是關閉);設為 `on` 後,AI 讀得到游標附近約
  500 行(`editor.accessibilityPageSize`)以及你在編輯器裡的選取。
- **等待視窗或元素。** `computer_wait_for` 最多等 30 秒,條件可以是標題含某段文字的視窗出現、
  某個視窗關閉,或名稱或值含某段文字的元素出現或消失(例如「載入中」)。等視窗只讀視窗清單,
  不需要核准。等元素的核准方式與讀 UI 樹相同:App 要獲准,Deskpass 也會取得它的鎖。兩者都
  不送輸入、不動前景,AI 手上的 UI 樹在等待期間仍然有效。時間到了會如實說明,其他什麼都不會發生。
- **背景操作。** 元素動作與捲動經 UI Automation 完成,不把視窗帶到前面,也不移動滑鼠游標。
  每個動作前,Deskpass 先等你的鍵盤停 0.3 秒(最多等 3 秒);App 還是搶走前景時,立刻還給你的
  視窗。
- **停止鍵。** 實體的 Ctrl+Alt+Esc 任何時候都能停止 AI;AI 在前景操作時,單按 Esc 也可以。
  AI 自己送出的按鍵不算。停止之後,Deskpass 會先問你,AI 才能繼續。
- **超出 App 範圍的按鍵要另外同意。** 核准 App(即使選「永遠允許」)不包含會影響 App 以外的
  組合鍵:任何含 Win 鍵的組合、`alt+f4`、`ctrl+alt+delete`、`alt+tab`、`ctrl+alt+tab`、
  `alt+escape`、`ctrl+escape`、`ctrl+shift+escape`、`ctrl+alt+escape`、`alt+f8` 與 `alt+f11`,
  多按其他鍵也一樣。`computer_press_key` 要等你在 Deskpass 自己的 Windows 對話框裡,對該 App
  允許該組合之後才會送出。按住 Win 鍵的點擊或拖曳需要同樣的同意,也共用同一個回答。回答只到
  MCP server 重新啟動為止,不會寫入磁碟,每次詢問與回答都會記錄 App 與組合鍵。
- **不重複執行,並說清楚做了沒。** 會改變狀態的呼叫可以帶一個 AI 自己取的 `action_id`。
  用同一個 `action_id` 再送同一個呼叫,會拿回第一次的結果(第一行標示為重播),
  不會再做一次,即使第一次呼叫還在等你回答核准詢問。AI client 在 Deskpass 送出任何輸入
  之前取消呼叫時,就什麼都不送,你對核准詢問的回答照樣記住。AI 被告知:每個新動作用新的
  `action_id`,只有沒收到結果、要重送同一個呼叫時才沿用。這些紀錄只留在 server 的記憶體
  (10 分鐘,最多 200 筆),不寫入磁碟。這類呼叫失敗時,結果會說明輸入有沒有送出:`outcome`
  是 `not_performed`(什麼都沒送出,可以安全重做)、`partial`(只送出一部分輸入)或
  `unknown`(輸入已送出,不知道有沒有生效)。遇到 `partial` 或 `unknown`,AI 會先看畫面,
  不會重做。AI 若連續三次以同一個錯誤失敗同一個呼叫,錯誤訊息會請它換方法;這只是提醒,
  不會拒絕。
- **日誌不記內容。** 日誌記下每個動作與它操作的 App,不記輸入的文字、剪貼簿內容或截圖。
  會改變狀態的呼叫失敗時還會記下 `outcome`,帶 `action_id` 的呼叫還會記下編號與是否為重播。

</details>

設計說明、每個工具與技術限制見 [docs/development.md](docs/development.md)(英文)。
術語定義在 [CONTEXT.md](CONTEXT.md),設計決定在 [docs/adr/](docs/adr/)。

## 支援範圍

- **Windows 10(2004 以上)與 Windows 11,x64。** ARM64 未測試。沒有 macOS 或 Linux 版本。
- **已在 Claude Code 測試。**
- **CodeBuddy、Cursor、Claude Desktop 與 Codex CLI:** 下面有設定方式,協定已用一個沒有
  elicitation 的通用 stdio MCP client 驗證,但還沒有在這些 client 裡實際測試。
- 其他 stdio MCP client 用同樣方式應該可行,未測試。

## MCP client 設定

Deskpass 是 stdio MCP server:指令是 `node`,唯一的參數是安裝好的 `dist\index.js` 的完整
路徑。`install.ps1` 會印出這台電腦的確切定義並複製到剪貼簿,貼上即可。下面的例子用預設
位置 `%LOCALAPPDATA%\Programs\Deskpass\dist\index.js`;把 `<you>` 換成你的 Windows 使用者
名稱。在 JSON 與 TOML 裡,每個反斜線都要寫兩次。

```json
{
  "mcpServers": {
    "deskpass": {
      "command": "node",
      "args": ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
    }
  }
}
```

| Client | 設定放在哪裡 | 要加什麼 |
|---|---|---|
| Claude Code | `claude` 指令,在任何資料夾執行。PATH 上有 `claude` 時,`install.ps1` 會替你執行。 | `claude mcp add --scope user --transport stdio deskpass -- node "C:\Users\<you>\AppData\Local\Programs\Deskpass\dist\index.js"`,之後 `claude mcp list` 會列出 `deskpass`。 |
| CodeBuddy | CodeBuddy 設定(聊天面板右上角)→ MCP 分頁 → 新增 MCP(JSON 編輯器)。 | 下面那一段。CodeBuddy 需要 `"type": "stdio"`。 |
| Cursor | 所有專案用 `%USERPROFILE%\.cursor\mcp.json`,單一專案用專案裡的 `.cursor\mcp.json`。 | 印出來的定義,原樣貼上。 |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json`(Settings → Developer → Edit Config)。 | 印出來的定義,原樣貼上;檔案裡已經有 `mcpServers` 物件時,只把 `"deskpass": { ... }` 這一項加進去。之後重新啟動 Claude Desktop。 |
| Codex CLI | `%USERPROFILE%\.codex\config.toml` | 下面的 TOML。 |

CodeBuddy:

```json
{
  "mcpServers": {
    "deskpass": {
      "type": "stdio",
      "command": "node",
      "args": ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
    }
  }
}
```

Codex CLI(`config.toml`):

```toml
[mcp_servers.deskpass]
command = "node"
args = ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
```

其他 stdio MCP client 也一樣:指令 `node`,一個參數(`dist\index.js` 的完整路徑),server
名稱隨你取。改完 client 的設定後,重新啟動 client。

已知限制:不支援 MCP elicitation 的 client,會改由 Windows 核准對話框詢問,而不是在 client
裡詢問。如果那個 client 的工具呼叫逾時比你回答對話框的時間短,client 可能在對話框還開著時就
放棄這次呼叫。Deskpass 用兩種方式避免動作做兩次。client 若在送出任何輸入之前取消呼叫
(MCP 取消),你按允許之後也什麼都不會送出,而且你的回答會被記住,重試時不會再問。
agent 若用同一個 `action_id` 重送呼叫,Deskpass 會回傳第一次的結果,不會再做一次。Claude
Code(以 2.1.334 確認過)在工具逾時時會送出取消,所以逾時之後才回答的核准不會送出任何輸入;
`action_id` 重送則保護不會送出取消的 client。沒有帶 `action_id` 就重複的呼叫沒有這層保護。這時先在對話框
按允許,再請 agent 重做一次;核准會依你的設定記住。

完整的繁體中文使用手冊(第一次核准、設定網頁、背景操作、緊急停止、SmartScreen、解除安裝)
在 [docs/user-guide.zh-TW.md](docs/user-guide.zh-TW.md)。

## 證據

只放可以重現的數字,不放速度或成功率的 benchmark。

- **npm 測試:** 711 個測試,707 個通過、4 個略過(會開出真實視窗的端對端測試在沒有桌面
  時略過),照 CI 的方式以 `DESKPASS_NO_DESKTOP=1` 執行。
- **Rust 單元測試:** 109 個通過(在 `helper/` 執行 `cargo test --bins`)。
- **Rust 桌面測試:** `helper/tests` 的整合測試會操作真實視窗,所以 CI 只確認它們能編譯;
  它們在真實桌面上執行。
- **CI:** 每次 push 到 `master` 與每個 pull request,都會在 `windows-latest` 上跑
  TypeScript 建置、Rust 單元測試與 npm 測試([workflow](.github/workflows/ci.yml))。

## 已知限制

- 只支援 Windows 10(2004 以上)與 Windows 11。
- 不能操作以系統管理員身分執行的視窗,Deskpass 也不會替自己提升權限。
- 解除封鎖的 Windows Terminal:Windows Terminal 1.18 以上所有視窗共用一個程序,所以 AI
  client 若跑在這種視窗裡,所有 Windows Terminal 視窗都會對 AI 封鎖;請把 AI client 改開在
  別處。Deskpass 讀不到 AI client 往上的程序時,不認任何 Windows Terminal 的解除,直到
  helper 能回答(失敗的查詢下次檢查會再問一次)。Windows Terminal 若是預設終端機,而執行 AI
  client 的 shell 是從「開始」或「執行」啟動的,承載它的 Windows Terminal 不在那串程序裡,
  認不出來(Windows 11 會把主控台交給它);請在 Terminal App 裡面啟動 AI client,或在
  Windows Terminal 以外(例如 VS Code)。
- 沒有簽章的 App 是依路徑認出來的:程式搬了位置,或之後換成有簽章的版本,你對它做的
  設定(例如封鎖)就不再套用,而且日誌不會提醒。有簽章但檔名和版本資訊裡的原始檔名不同
  (改名的副本)、或沒有版本資訊的 App 也一樣,只能允許一次。有簽章的 Electron App(例如
  VS Code)例外:它們的版本資訊寫的是 Electron,仍然可以永遠允許。
- AI 不能在密碼欄打字或貼上,會請你自己輸入;但 App 沒有標示成密碼欄的欄位,Deskpass
  認不出來。
- 打字與按鍵跟著 App 的速度,比貼上慢;長文字要分成多次。部分 Windows 內建的 UWP App
  (小算盤、設定)無法確認每個鍵都被讀到,AI 會被要求截圖確認。
- Deskpass 改用把 App 帶到前面的方式時,偶爾會掉一個鍵;測試中在自然情況下約 30 次 1 次。
- 背景操作:
  - 不是每個 App 都做得到。網頁內容與自己畫畫面的 App(例如小畫家的畫布)通常沒有可以
    動作的元素,AI 會收到 `background_unavailable`,可以改用前景重做。
  - 背景捲動是對該點底下的視窗投遞滾輪訊息,沒有動靜時改用 UI Automation 捲動該點底下的清單或窗格,不是用真正的滑鼠滾輪:一步是一個小幅
    增量,距離不一定等於滾輪一格,AI 會截圖確認。捲動預設走背景,這和先前版本不同;該點底下
    沒有可捲動的東西時,AI 會收到 `background_unavailable`,可以改用前景重做。
  - 背景點擊是 UI Automation 動作,不是真的滑鼠點擊。少數 App 只認真的滑鼠:動作回報
    成功,畫面卻沒變。AI 會截圖確認。
  - 少數 App 的核取方塊,偶爾背景勾選沒有生效;結果會如實回報狀態沒變,AI 可以重做。
  - App 搶走前景到 Deskpass 還給你之間的那一瞬間,你剛好打的鍵可能進到那個 App。所以
    Deskpass 會先等你停手。
  - 偶爾前景沒能還給你:動作已經完成,但你的視窗失去焦點。AI 會知道,不會重做;自己點回
    你的視窗即可。
  - 你最前面的視窗若是不能取得焦點的視窗(例如螢幕小鍵盤),動作後視窗的疊放順序可能
    和原本不同。
  - App 自己畫的下拉選單彈出視窗可能出現在你的視窗上面;Deskpass 不會移動它。

## 測試

需要 Node.js 22 以上,以及 Rust stable 的 MSVC 工具鏈(Visual Studio C++ 建置工具)。

```powershell
npm ci
npm run build:ts
$env:DESKPASS_NO_DESKTOP = "1"   # 和 CI 一樣,略過會開出真實視窗的端對端測試
npm test
cargo test --manifest-path helper/Cargo.toml --bins
```

不設 `DESKPASS_NO_DESKTOP` 時,`npm test` 也會跑端對端測試;`npm run test:rust` 會跑
`helper/tests` 的桌面測試。它們會對本專案自己的測試視窗送出真實輸入:請保持螢幕解鎖、
不要動滑鼠鍵盤,也不要同時跑這兩套。細節見 [docs/development.md](docs/development.md)。

## 參與貢獻

建置、測試與兩份 README 如何保持一致,見 [CONTRIBUTING.md](CONTRIBUTING.md)。版本紀錄在
[CHANGELOG.md](CHANGELOG.md)。回報安全問題請照 [SECURITY.md](SECURITY.md)。

## 致謝

- [trycua/cua](https://github.com/trycua/cua):它的 Windows driver 明確區分背景與前景兩種
  送達方式,影響了 [ADR 0001](docs/adr/0001-uia-actions-background-delivery.md)。Deskpass
  參考了它的做法,沒有複製程式碼。
- [Hallpass](https://github.com/norton77930/hallpass):Chrome 版的姊妹專案,Deskpass 的
  安裝腳本照它的做法。

## 授權

[MIT](LICENSE)。
