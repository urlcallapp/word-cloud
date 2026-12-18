# ענן מילים | Word Cloud

A live word cloud for small groups. A host opens a round, shares the session’s QR or entry link, and projects a password-protected cloud. Participants submit up to three short responses from their phones without a Google login. Each session has separate results and entry links; hosts who unlock management with the host key can export current word counts as CSV and remove a word after confirmation. The app accepts Hebrew and English and needs no frontend build or paid API. QR generation is offline using the vendored MIT `qrcode-generator` 2.0.4 (see `vendor/LICENSE.txt`); nothing is loaded from a CDN.

## Preview and tests

- `python3 -m http.server 8000`, then open `http://localhost:8000/display.html?demo=1`. The sample and its participant screen don't save data.
- `npm test` runs the Apps Script logic against a mocked Google Sheets API and checks transport URL validation (Node 22+, no dependency install needed).
- `node tests/browser.mjs` needs Chrome and Node 22+. Set `CHROME` to the executable path if it isn't `google-chrome`. It uses a synthetic Pages origin and mocked Google/Sheets bridge. It is not a live Google deployment test. For independent pixel decoding of both QR codes, optionally install `jsqr@1.4.0` and `pngjs@7.0.0` in a separate temporary directory and point `QR_DECODE_MODULES` at its parent of `node_modules`.

[Deployment and operating notes](DEPLOY.md)
