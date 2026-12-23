HTML pages from an agent are served at `/html/<128-bit random key>` with a CSP `sandbox` header without `allow-same-origin`, in the chat, full screen and in a new tab alike.

Why an address and not `srcdoc`: a new tab needs an address, and the header seals the page wherever it is opened. Why a secret key and not the sign-in: the sign-in is a header the app adds, which frames and new tabs don't send; anyone with the address can read that one page until the discussion is deleted.
Surprise: a sealed page sends `Origin: null`, and TigerMilk used to accept that on writes when no password is set. A page an agent wrote could have called the API. `crossSiteProblem` in server/app.ts now refuses it.
Surprise: a page sized with `100vh` grows forever when the frame follows its height; web/src/shared/card-height.ts notices the small steady steps and holds the size.
The page's bootstrap script (server/shared/htmlcard/runtime.js) is adapted from T3 Code, MIT; the notice is in server/shared/htmlcard/LICENSE-t3code.
The agent is told nothing about the card's size: told "about 700px wide", it made websites for a 700px card. The card adapts instead (web/src/shared/card-height.ts). A page that is tall, or uses `vh` or `innerHeight`, becomes a 1280px window, zoomed out; on a phone it keeps the phone's width. A spec page is always shown whole.
Surprise: `* { margin: 0; padding: 0 }` lost from our `body { padding }`, and our 14px on `:root` made every `rem` smaller. base.css is in a `@layer` now, and leaves the font size alone.
Surprise: a sealed page throws when it only touches `localStorage`, which stopped whole apps. runtime.js gives it one in memory.
