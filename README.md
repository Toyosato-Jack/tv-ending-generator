# 番組のエンディングジェネレータ

**スマホ・ブラウザで試す（GitHub Pages）: https://toyosato-jack.github.io/tv-ending-generator/**

バラエティ番組（めちゃイケ「おだいばZ会」風）のエンディング映像を作るWebアプリです。
左側の金色に光る丸枠（丸い窓）の中で複数の動画を自動カット構成して再生し、右側では日本語のスタッフロールが下から上へスクロールします。BGMを付けてMP4として書き出せます。

## 主な機能

- **複数の動画素材**: ローカルの動画ファイル（MP4 / MOV / WebM / MKV など）のアップロードと、YouTube URL（サーバー側で `yt-dlp` により取得）を混在して追加できます。
- **AI自動カット構成**: 各動画の長さ・シーン切替・動きや明るさのエネルギーを `ffmpeg` / `ffprobe` で解析し、複数の動画から見せ場を組み合わせたカット割りを自動生成します。BGMがある場合は長さをBGMに合わせ、テンポ（ビート）を推定してカット位置をビート付近に揃えます。
  - テンポのプリセット: **テンポ速め** / **バラエティ標準** / **しっとり感動**
  - 生成後のカット一覧は、動画・開始位置・長さ・順番を手動で編集できます。「再構成する」で別パターンを作れます。
  - 任意: 環境変数 `OPENAI_API_KEY` を設定すると、LLM（OpenAI互換API）によるカットプランの調整を試みます。失敗時や未設定時は内蔵アルゴリズムで動作します（APIキー不要）。
- **BGM**: 音声ファイル（MP3 / WAV / M4A など）のアップロード、または YouTube URL からの音源抽出。開始位置・音量・フェードイン／フェードアウトを調整できます。
- **スタッフロール編集**: セクション見出し `[企画・構成]`、役職＋名前 `〈出演〉 岡村 隆史`（2人目以降は下に揃えて表示）、右寄せの名前、中央テキスト、区切り線、空白を編集できます。テキストモードとバラエティ番組プリセット付き。文字サイズ・フォント（ゴシック／明朝／ドット風）・文字色・縁取り色・スクロール（動画の長さに自動フィット／速度指定）を設定できます。
- **画角**: 16:9（HD）または 4:3（クラシック）、1080p / 720p。
- **ブラウザプレビュー**: Canvas 上で丸枠内の動画再生とスタッフロールのスクロール、BGMをリアルタイムに確認できます。
- **MP4書き出し**: サーバー側で Pillow が高解像度の背景・金色の丸枠・スタッフロール画像（日本語フォント Noto Sans CJK、縁取り＋影付き）を描画し、`ffmpeg` で丸く切り抜いた動画カット、スクロールするスタッフロール、BGMを合成して H.264/AAC の MP4 を出力します。進捗表示とダウンロードに対応。

## ブラウザ単体モード（GitHub Pages）

GitHub Pages 版はバックエンドなしで、ブラウザ内だけで動作します。

- 動画ファイル・BGMファイルは端末から選ぶだけで読み込めます（アップロード不要）。
- 「自動カット構成」はブラウザ内で動画を解析して、テンポのプリセットと目標の長さ（BGMの長さ）に合わせてカット割りを作ります。
- 動画を追加していない状態でも、金色の丸枠の中にデモアニメーションが表示され、「プレビュー再生」でスタッフロールのスクロールを確認できます。
- ブラウザが対応していれば「WebMで録画して保存」でプレビューを録画できます（非対応の場合はボタンが無効になります）。
- YouTube URLの読み込みとサーバーでのMP4書き出しは、バックエンドを起動したローカル環境／Dockerでのみ利用できます（画面上にもその旨を表示します）。

モードは `VITE_STATIC_MODE=true` で固定できます。指定がない場合は `/api/health` に接続できなければ自動的に単体モードになります。
`VITE_BASE_PATH` で公開パスを指定します（既定 `/`、GitHub Pages では `/tv-ending-generator/`）。`main` へのプッシュで `.github/workflows/deploy-pages.yml` が自動デプロイします。

## 構成

```
backend/
  app/
    main.py       FastAPI エンドポイント（アップロード、YouTube取得、自動カット、レンダリングジョブ）
    models.py     リクエスト／データモデル
    media.py      メディアライブラリと ffprobe
    youtube.py    yt-dlp による動画／音源の取得
    auto_cut.py   動画解析と自動カット構成（＋任意のLLMフック）
    graphics.py   背景・金色の丸枠・スタッフロールの Pillow 描画、クレジットのテキスト解析
    renderer.py   ffmpeg による MP4 合成
  fonts/          任意のフォント配置場所
  tests/          pytest
frontend/         React + TypeScript + Vite
Dockerfile / docker-compose.yml
```

## 必要なもの

- Python 3.10 以上
- Node.js 20 以上
- `ffmpeg` / `ffprobe`
- 日本語フォント（Noto Sans CJK JP 推奨）

## Docker で起動

```bash
docker compose up --build
```

ブラウザで http://localhost:8000 を開きます。

## ローカル開発

```bash
# バックエンド
python3 -m venv .venv
. .venv/bin/activate
pip install -r backend/requirements-dev.txt
uvicorn app.main:app --app-dir backend --reload --port 8000

# フロントエンド（別ターミナル）
cd frontend
npm install
npm run dev
```

ブラウザで http://localhost:5173 を開きます（`/api` は 8000 番へプロキシされます）。

フロントエンドをビルドしてバックエンドだけで配信することもできます。

```bash
cd frontend && npm run build && cd ..
uvicorn app.main:app --app-dir backend --port 8000
# → http://localhost:8000
```

## テスト

```bash
. .venv/bin/activate
cd backend && python -m pytest -q
cd ../frontend && npx tsc --noEmit -p tsconfig.app.json && npm run build
```

## 環境変数

| 変数 | 説明 |
| --- | --- |
| `DATA_DIR` | アップロード素材とレンダリング結果の保存先（既定: `backend/data`） |
| `JP_FONT_PATH` | 使用する日本語フォントファイルのパス |
| `OPENAI_API_KEY` | 設定するとLLM補助カットプランナーを有効化（任意） |
| `OPENAI_BASE_URL` / `OPENAI_MODEL` | OpenAI互換APIのURLとモデル名（任意） |
| `YTDLP_MAX_DURATION` | YouTubeから取得する動画の最大長（秒、既定 3600） |
| `MAX_UPLOAD_MB` | アップロードの最大サイズ（MB、既定 2048） |

## スタッフロールのテキスト記法

```
[おだいばZ会]

〈出演〉 岡村 隆史
　　　　矢部 浩之

----------------

[企画・構成]
　　　高須 光聖

ご視聴ありがとうございました
```

- `[...]` … セクション見出し
- `〈...〉 名前` … 役職＋名前。続く字下げ行は同じ役職の名前として下に揃えます
- セクション見出しの後の字下げ行 … 名前（右寄せ）
- `------` … 区切り線
- 空行 … 空白
- その他 … 中央寄せテキスト

## 注意

YouTube の動画・音源は、権利をお持ちのもの、または利用が許可されているもののみご利用ください。
