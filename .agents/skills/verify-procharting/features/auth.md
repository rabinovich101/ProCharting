# Account sign-in

Users sign in with Google or GitHub (OAuth) or with email and password, from the chart's
`Log in` / `Sign up` dialog or from the account gate on `/scanner` and `/backtester`.

## Sub-features

- `auth-oauth-retry`: a failed OAuth callback does not break the next sign-in. GoTrue sends the
  browser back to the page with `error`, `error_code` and `error_description` in the query and
  again in the fragment. Once auth-js has read them, the address bar drops them. The next
  `Continue with Google` sends a `redirect_to` without them that keeps the page's own params
  (`symbol`), and the tab signs in.
- `auth-email`: email signup, login, the confirmation checkpoint and password recovery.
- `auth-logout`: when `POST /auth/v1/logout` fails (5xx), auth-js (2.110.2 and later) still
  removes the local session. The account menu and the email-confirmation page then say
  `You are logged out on this device. Other sessions could not be signed out.`, and a reload
  stays signed out. `Could not log out. Please try again.` appears only while a session remains.

## How to get to it (user POV)

- On `/`, click `Log in` or `Sign up`, then `Continue with Google` or `Continue with GitHub`.
- Signed out on `/scanner` or `/backtester`, the account gate opens the same dialog.
- A failed callback lands on
  `/?error=server_error&error_code=unexpected_failure&error_description=...&symbol=...#error=...&sb=`.

## Driving it with Playwright

- **OAuth retry:** run
  `rtk pnpm --dir app/procharts exec playwright test tests/e2e/email-auth.spec.ts -g "OAuth"`.
  The test loads the failed-callback URL and requires the address bar to become
  `/?symbol=ETHUSDT`. It clicks `Continue with Google` and answers `/auth/v1/authorize` with a
  302 to `redirect_to#access_token=...`. It then requires `redirect_to` to equal
  `/?symbol=ETHUSDT`, one `GET /auth/v1/user`, and the button
  `Signed in as e2e-email@example.com. Sign out`.
- **Return URL and address-bar cleanup helpers:** `npm --prefix app/procharts run test:auth-middleware`
  (`tests/oauth-redirect.test.mts`).
- **Failed remote logout:** `account-menu.spec.ts -g "failed remote logout"` and
  `email-auth.spec.ts -g "failed remote sign-out"`. Both answer `/auth/v1/logout` with a 503.
- **Email flows:** the rest of `email-auth.spec.ts`. `signed-out-auth.spec.ts` covers the guest
  chrome and the dialog's provider buttons.

## Gotchas

- `installAuthMocks` answers any `/auth/v1/*` path it does not know with a 500. Register the
  authorize route after it, because the later route wins.
- Before the fix the failure is silent. The callback returns 302, the browser never sends
  `GET /auth/v1/user`, and the dialog shows nothing.
- The mocked flow proves neither that Google or GitHub accept the callback nor that GoTrue's
  allow-list accepts `redirect_to`. That needs a real sign-in on production.
