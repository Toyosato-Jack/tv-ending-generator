# フォント

スタッフロールの描画には日本語フォント（Noto Sans CJK JP など）を使用します。
Docker イメージには `fonts-noto-cjk` が含まれます。

別のフォントを使いたい場合は、このフォルダに以下の名前で配置するか、環境変数 `JP_FONT_PATH` にフォントファイルのパスを指定してください。

- `NotoSansCJKjp-Bold.otf`（ゴシック体）
- `NotoSerifCJKjp-Bold.otf`（明朝体）
- `DotGothic16-Regular.ttf`（ドット風）
