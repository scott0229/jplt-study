"""Generate pronunciation MP3s for every kana and example word with Google Cloud Text-to-Speech.

Reads the kana (ROWS) and example words (WORDS, WORDS2) straight out of public/index.html,
plus the readings of the JLPT words in public/vocab.js, so adding a word and re-running
this script is all it takes.

    py scripts/make_audio.py                 # only clips that don't exist yet
    py scripts/make_audio.py --force         # regenerate everything
    py scripts/make_audio.py --voice ja-JP-Neural2-C

The API key comes from .dev.vars (gitignored), line `GOOGLE_TTS_KEY=...`. It is sent in a
header, never printed, and never written anywhere else.

Files land in public/audio/<codepoints>.mp3, e.g. ほし -> 307b-3057.mp3. The page uses the
same naming (audioName() in index.html).
"""
import argparse
import base64
import json
import pathlib
import re
import sys
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = ROOT / "public" / "index.html"
OUT = ROOT / "public" / "audio"
VARS = ROOT / ".dev.vars"
API = "https://texttospeech.googleapis.com/v1/text:synthesize"


def audio_name(text):
    return "-".join(format(ord(c), "x") for c in text) + ".mp3"


def read_key():
    if not VARS.exists():
        sys.exit(f"找不到 {VARS}。請在裡面加一行 GOOGLE_TTS_KEY=你的金鑰")
    for line in VARS.read_text(encoding="utf-8").splitlines():
        k, _, v = line.partition("=")
        if k.strip() == "GOOGLE_TTS_KEY" and v.strip():
            return v.strip().strip('"').strip("'")
    sys.exit(f"{VARS} 裡沒有 GOOGLE_TTS_KEY")


def texts_from_page():
    src = PAGE.read_text(encoding="utf-8")
    rows = src[src.index("var ROWS = ["): src.index("var WORDS = {")]
    kana = re.findall(r'\["([ぁ-ゖ]+)","', rows)
    words_block = src[src.index("var WORDS = {"): src.index("function wordsFor(")]
    words = re.findall(r'"[^"]+":\["([^"]+)"', words_block)
    # JLPT 單詞（public/vocab.js）：照讀音產生（網頁也是唸讀音）
    vocab = ROOT / "public" / "vocab.js"
    readings = re.findall(r'^\s*\["[^"]+","([^"]+)","', vocab.read_text(encoding="utf-8"), re.M) if vocab.exists() else []
    seen, out = set(), []
    for t in kana + words + readings:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


def synthesize(key, text, voice, rate):
    body = json.dumps({
        "input": {"text": text},
        "voice": {"languageCode": "ja-JP", "name": voice},
        "audioConfig": {"audioEncoding": "MP3", "speakingRate": rate},
    }).encode("utf-8")
    req = urllib.request.Request(API, data=body, method="POST", headers={
        "Content-Type": "application/json; charset=utf-8",
        "X-Goog-Api-Key": key,
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return base64.b64decode(json.load(res)["audioContent"])
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        sys.exit(f"Google TTS 回應 {e.code}：{detail}")


# 個別換聲音的字（逐字聽過挑的）：Neural2-B 的 き k 太弱、氣音太長，聽起來像 ひ；か、お 也改用 Aoede。
# 注意 Chirp3 每次產生的結果不一樣，有時只回一小段（約 0.25 秒、聽不到字）。
# 目前的 き（304d.mp3）、か（304b.mp3）、お（304a.mp3）是聽過確認的版本，並剪掉開頭多餘空白
# （Aoede 前面空白 0.4–0.8 秒，其他字約 0.1 秒）。用 --force 重做會換掉它們，重做後要再聽、再對齊開頭空白。
VOICE_FOR = {"き": "ja-JP-Chirp3-HD-Aoede", "か": "ja-JP-Chirp3-HD-Aoede", "お": "ja-JP-Chirp3-HD-Aoede"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="ja-JP-Neural2-B")
    ap.add_argument("--rate", type=float, default=0.9)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", nargs="*", help="只生成這幾個字（測試用）")
    args = ap.parse_args()

    key = read_key()
    OUT.mkdir(parents=True, exist_ok=True)
    texts = args.only or texts_from_page()
    made = skipped = 0
    for t in texts:
        path = OUT / audio_name(t)
        if path.exists() and not args.force:
            skipped += 1
            continue
        path.write_bytes(synthesize(key, t, VOICE_FOR.get(t, args.voice), args.rate))
        made += 1
    print(f"{len(texts)} 段：新生成 {made}，已存在略過 {skipped}（聲音 {args.voice}）")


if __name__ == "__main__":
    main()
