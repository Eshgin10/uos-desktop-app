# Focused desktop control: Utopia 0.8

The first version works through the Chrome companion and local file tools. It uses
existing signed-in tabs; it does not copy browser profiles/cookies or require Notion
OAuth. Native Notion and arbitrary desktop mouse/keyboard control are not included.

## Setup and examples

1. Quit Utopia from its tray, install the update, and reopen it.
2. In chrome://extensions reload the updated Utopia companion (0.8.0). If it was
   loaded from a separate extracted folder, replace that folder with the new companion.
3. Keep the existing pairing, or pair from Your space as before.
4. Open an HTTPS site, such as your signed-in Notion workspace. In the companion,
   click Allow this tab for 30 minutes and accept Chrome's site permission.
5. Ask Utopia to read/summarize that page. Example: “Read my allowed Notion tab and
   list the assignment deadlines shown.”
6. Ask for a small interaction: navigate a visible link, fill a search field, or append
   a short paragraph to a visible Notion text block. Approve the exact click/text
   shown in the desktop confirmation. The operator then reads the page again.
7. Use Stop all tab control to revoke every temporary tab grant. Grants also expire
   in 30 minutes, on cross-origin navigation, or when Chrome's session storage clears.

For files, connect folders and ask “Find my notes.md and open it” or “Show that file
in Explorer.” Existing guarded text editing and undo are unchanged. Opening a PDF
or Office document uses its default app; it does not add PDF/Office content parsing.

## Implementation and cost

- browser_tabs returns only expressly allowed tabs, not the full browser inventory.
- browser_read returns up to 16,000 visible text characters and 100 bounded control
  references. No screenshots, password input values, scripts or cookies are returned.
- browser_act accepts only click, type and scroll on a fresh snapshot. It cannot
  accept arbitrary selectors, JavaScript, keyboard shortcuts or debugger commands.
- References are kept in Chrome's isolated world, bound to the URL, and expire after
  two minutes. The target must still exist and match its prior markup, label and value.
- Ordinary text fields are replaced; Notion editable blocks support append-only text.
  A click/input receipt is not proof of a saved document. A subsequent page read is
  required by the task verifier. Server-side save persistence is not verified.
- Click/type confirmations are based on the recorded actual target, URL and supplied
  text. Common sensitive labels are blocked as an extra guard; the label check alone
  is NOT a semantic security boundary. Sending, sharing, deletion, payment and account
  changes are unsupported. The user must inspect confirmations against their request.
- Interrupted inputs are never automatically replayed; subsequent browser writes in
  that task stop for review. A restarted companion does not reclaim already-run jobs.
- Only the latest page snapshot retains its controls in model context; older page text
  is reduced to 800 characters. The coordinator still caps each attempt at 12 model
  calls and two searches. Longer interactions may need another request.
- Local queue polling speeds up to two seconds only while a tab grant exists. Polling
  makes no model calls. The existing 30-second alarm remains for document actions.

## Known limits and validation

This is DOM-based control. Canvas apps, frames, controls requiring trusted keyboard
input, unsupported editors and changing site layouts can fail. Notion uses a complex
editor; append behavior and its eventual save must be checked on a real account.
The extension does not crawl the whole workspace or discover hidden private pages.
Clicking a navigation link may interrupt script execution; uncertain results stop
rather than guessing success. Re-read/inspect before starting another write request.

Automated tests cover scoped grants, expiry, revocation, origin changes, stale targets,
input events, excluded password fields, queue cancellation and replay prevention.
Real Windows/Chrome/Notion sign-in and editing have not been exercised in this Linux
workspace. The installer remains unsigned pending a verified publisher identity.
