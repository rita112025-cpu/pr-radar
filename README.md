# PR 雷達

一頁列出我所有 repo 裡開著的 PR，依「哪些在等我」分類：要修、合併前必做、等你決定、等你審查、等你實測、還不能合併、可以合併、草稿、bot。

合併條件直接從 PR 說明擷取，例如「尚未驗證」「待決定」段落、含「合併前」或「do not merge」的句子、未勾選的 `- [ ]`，以及「#14 合併後」這類依賴。已勾選的 `- [x]` 和只寫「無」的段落不算。

只有 GitHub 回報現在就能合併的 PR 才會列為「可以合併」；檢查中、落後主分支或合併狀態未確認的列為「還不能合併」。

## 資料來源

- **公開頁面**：GitHub Actions 每小時用內建 token 產生 `data.json`。內建 token 只讀得到公開 repo，`scripts/build-data.cjs` 也會再濾掉私有 repo，所以私有 PR 不會發布。
- **私有 repo**：在頁面按「看私有 repo」，貼上 fine-grained token（Only select repositories，只選需要看的 repo；設短期限，例如 30 天；Pull requests、Commit statuses、Metadata 皆 Read-only）。token 只留在分頁的記憶體，不會儲存，重新整理後要再貼一次；頁面直接向 api.github.com 即時讀取。

## 本機產生資料

```powershell
$env:GITHUB_TOKEN = (gh auth token); node scripts/build-data.cjs <你的帳號> data.json
```

沒有任何相依套件，需要 Node 18 以上。

## 測試

```powershell
node --test tests/lib.test.cjs
```
