# まなびドライブの音源

下記は Freesound で [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) として公開された素材です。各リンクから作者と原音を確認できます。

| ゲーム内の音 | 作者と素材 |
| --- | --- |
| `cruise` | [TheLittleCrow · Mini Cooper S のエンジン（接触マイク）](https://freesound.org/people/TheLittleCrow/sounds/669618/) |
| `load, surge` | [editboy23 · シャシーダイナモ上でのエンジン回転と加速](https://freesound.org/people/editboy23/sounds/496171/) |
| `diesel` | [soundjoao · ディーゼル車のモーター音](https://freesound.org/people/soundjoao/sounds/325808/) |
| `twin` | [rcroller · Yamaha V Star のエンジン](https://freesound.org/people/rcroller/sounds/424142/) |
| `asphalt` | [gecop · 高速道路を走る車の車内音](https://freesound.org/people/gecop/sounds/521766/) |
| `ignition` | [Beetlemuse · 発進時の吹け上がり](https://freesound.org/people/Beetlemuse/sounds/678961/) |
| `ignition, change, coast` | [conicity · Lotus Elise の変速操作](https://freesound.org/people/conicity/sounds/697837/) |
| `rubber` | [audible-edge · Chrysler LHS のタイヤ音](https://freesound.org/people/audible-edge/sounds/71737/) |
| `surge` | [EwanPenman11 · ターボの過給とブローオフ](https://freesound.org/people/EwanPenman11/sounds/659544/) |
| `surge, clear, podium` | [doudar41 · 風切り音と衝撃音](https://freesound.org/people/doudar41/sounds/728520/) |
| `clear, prize` | [xkeril · 低音のアタック](https://freesound.org/people/xkeril/sounds/671306/) |
| `clear, prize, coast` | [_lucy · 正解・不正解のチャイム](https://freesound.org/people/_lucy/sounds/780010/) |
| `prize, podium` | [lowve · 連続正解・ゴールのチャイム](https://freesound.org/people/lowve/sounds/772277/) |
| `podium` | [Qvantor · ゴールのファンファーレ](https://freesound.org/people/Qvantor/sounds/878617/) |

## 加工と再生

音源を抜き出し、帯域と音量を調整して、モノラルの MP3（32 kHz、112 kbps）に変換しました。発進・加速・回答・ゴールの音は複数の素材を重ね、音程と発音の間隔を調整しています。旋回中のタイヤ音は車が曲がる方向に振り分けます。

走行音は波形の位相が近い箇所を選び、末尾と先頭をクロスフェードしています。`period` は繰り返す区間の秒数です。両端に前後の音を 0.1 秒ずつ付け、圧縮時の余白を避けて 0.1 秒から `0.1 + period` 秒までをループします。

`recordings.js` に各 MP3 を Base64 で収録しています。ローカルで `index.html` を直接開いた場合やオフラインでも再生できます。再生時に外部の音源サイトへの通信は発生しません。
