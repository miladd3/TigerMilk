HTML pages from an agent are served at `/html/<128-bit random key>` with a CSP `sandbox` header without `allow-same-origin`, in the chat, full screen and in a new tab alike.

Why an address and not `srcdoc`: a new tab needs an address, and the header seals the page wherever it is opened. Why a secret key and not the sign-in: the sign-in is a header the app adds, which frames and new tabs don't send; anyone with the address can read that one page until the discussion is deleted.
Surprise: a sealed page sends `Origin: null`, and Tigermilk used to accept that on writes when no password is set. A page an agent wrote could have called the API. `crossSiteProblem` in server/app.ts now refuses it.
Surprise: a page sized with `100vh` grows forever when the frame follows its height; web/src/shared/card-height.ts notices the small steady steps and holds the size.
The page's bootstrap script (server/shared/htmlcard/runtime.js) is adapted from T3 Code, MIT; the notice is in server/shared/htmlcard/LICENSE-t3code.
