# vendor/ — third-party browser libraries, served from this origin

nginx.conf's Content-Security-Policy allows scripts from this site only (`script-src 'self'`), so
CDN copies (cdn.jsdelivr.net) are blocked. Each file is copied unmodified from its npm package:

| Folder | Package | Used by |
|---|---|---|
| `jspdf/` | jspdf 2.5.1, jspdf-autotable 3.8.2 | PDFs (quotes, reports, orders) — see `jspdf/README.md` |
| `chartjs/` | chart.js 4.4.0 (`dist/chart.umd.js`) | Charts on Home/Reports, accounting, SaaS Ops |
| `pdfjs/` | pdfjs-dist 3.11.174 (`build/pdf.min.js`, `pdf.worker.min.js`) | Knowledge Base PDF import |
| `mammoth/` | mammoth 1.6.0 (`mammoth.browser.min.js`) | Knowledge Base Word import |
| `lamejs/` | lamejs | voice notes |
| `opus-recorder/` | opus-recorder 8.0.5 (`dist/encoderWorker.min.js`, MIT) | WhatsApp voice notes from browsers that don't record Opus (`voice-ogg.js`). Runs WebAssembly: nginx.conf gives this one worker file its own CSP |

dashboard.html loads them only when a screen needs them (`lvLib()` in its `<head>`), with `?v=<the
library's version>`, so browsers can cache them for a year. To upgrade one, replace the file and
change that version in `lvLib`.
