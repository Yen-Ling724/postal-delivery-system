# 掛號郵件預約投遞系統（作品集專案）

讓收件人在掛號郵件投遞**之前**收到通知，並自己選擇：

1. 今天在家簽收
2. 授權代收（管理員或家人）
3. 改投 i郵箱
4. 改日再送
5. 改到週六營業的郵局領取

目標是減少郵差二次投遞，以及收件人請假去郵局領件的情況。

> 本專案為個人作品集與研究，非中華郵政官方系統。郵件、收件人與地址皆為虛構。

**線上展示**：https://yen-ling724.github.io/postal-delivery-system/

## 目前進度

- [x] 法規與現況研究 → [docs/研究筆記.md](docs/研究筆記.md)
- [x] 週六營業郵局名單 → [data/saturday_post_offices.csv](data/saturday_post_offices.csv)
- [x] 系統原型：郵局後台、收件人、郵差、成效四個畫面即時同步（2026-12-14 上線）
- [ ] 打客服確認規則
- [ ] 問卷調查、郵差訪談

## 展示流程

1. 首頁按「開始展示」，系統會建立一組場景代碼
2. **郵局**：按「發送投遞前通知」
3. **收件人**：替林小明選擇收件方式
4. **郵局**：按「模擬其他收件人回覆」，再按「回覆截止，派發郵差」
5. **郵差**：逐站投遞（代收件要核對取件碼）
6. **成效**：比較有沒有這個系統，失敗投遞和郵差跑的站數差多少

可以用手機開「收件人」畫面（右上角「複製收件人連結」），電腦開其他畫面，兩邊會同步。

## 技術

- 純前端：HTML、CSS、JavaScript 模組，不需要安裝套件
- Firebase：Firestore 讓各畫面即時同步，訪客用匿名登入，不用註冊
- 安全規則在 [firestore.rules](firestore.rules)。修改後要到 Firebase 控制台 → Firestore Database → 規則，貼上全部內容並發布
- `assets/js/firebase.js` 裡的 apiKey 是 Firebase 網頁用的公開識別碼，不是密碼；資料安全由安全規則保護

## 本機預覽

```
python -m http.server 5190
```

然後開 http://127.0.0.1:5190 。直接點兩下開 HTML 檔不能用，因為 JavaScript 模組要經過網頁伺服器才能載入。

## 資料夾說明

| 檔案／資料夾 | 內容 |
|---|---|
| `index.html` | 首頁 |
| `app.html` | 展示畫面（四個畫面） |
| `assets/js/` | `app.js` 畫面與操作、`scenario.js` 示範情境與假資料、`firebase.js` 連線設定 |
| `assets/data/` | 網頁用的週六營業郵局名單（JSON，只含郵局，排除只賣集郵商品的故宮郵局） |
| `docs/` | 研究筆記、之後的痛點分析報告 |
| `data/` | 整理好的資料（CSV 可用 Excel 開啟） |
| `scripts/` | 抓取與整理資料的程式 |

## 更新週六郵局名單

```
python scripts/parse_saturday_offices.py
```

會重新下載中華郵政官網名單，覆蓋 `data/saturday_post_offices.csv`。網頁用的 `assets/data/saturday_offices.json` 不會自動更新，需要另外從 CSV 轉出。
