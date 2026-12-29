# Good First Issue Checker

Paste a GitHub issue link and find out whether it looks **available**, **already taken**, or **inactive** — before you spend time commenting or writing a fix.

Built with plain **HTML, CSS, and JavaScript**. No frameworks, no build step, no server, no sign-up.

## The problem

Beginners see a "good first issue" but they don't know whether someone is already working on it.
So they may waste time choosing an issue that is already taken or has already been fixed.

## What it tells you

| Verdict | Meaning |
| --- | --- |
| **Likely available** | The issue is open, nobody is assigned, and it is still inside the 3-day activity window. |
| **Already taken** | Another GitHub user is assigned to the issue. If it is also quiet, the activity signal is flagged **Inactive**. |
| **Inactive** | Nobody is assigned, and there has been no new comment for 3 full days. |
| **Assigned to you** | You entered your GitHub username in the optional settings, and you are the only assignee. |
| **Closed** | The issue is closed, so it is not open for a new claim. |

Verdicts are picked in this order: **Closed → Taken → Yours → Inactive → Likely available**. A taken issue can still show an “Inactive” flag in its activity signal.

### The rules in plain English

1. **Claim** — An issue counts as **taken** as soon as another GitHub user is assigned to it. Add your own username in settings and an issue assigned only to you becomes **Assigned to you** instead.
2. **Activity** — We look at the issue's opening date and the newest comment. Once **3 full days** pass without a new comment, the thread is flagged **inactive**. A brand-new issue with no comments stays active for its first 3 days.
3. **Availability** — Open + unassigned + inside the 3-day window = **likely available**.

Each check also shows the issue preview, the latest reply, labels, comment count, the repository owner, stars/forks/open items, and the last push date.

## Run it

```
git clone https://github.com/kamulyashet-coder/sosc-challenge-2.git
cd sosc-challenge-2
```


No installation is needed.

**Option 1 — open the file:** double-click `index.html` and it runs in your browser.

**Option 2 — tiny local server (recommended if your browser is strict about local files):**

```bash
# Python 3
python -m http.server 8000
```

Then open <http://localhost:8000>.

Or with Node.js:

```bash
npx serve .
```

## How to use it

1. Paste a GitHub issue URL, for example `https://github.com/owner/repo/issues/123`.
2. Short links also work: `owner/repo#123`. You can paste links with `?query`, `#hash`, or a trailing slash.
3. Press **Check issue** (or Enter).
4. Prefer a link? Add `?issue=<encoded issue URL>` to the page URL to auto-check it when the page opens.

The three example buttons run live checks on real public issues. Their statuses can change over time, just like any real issue.

### Optional settings

Click **Optional: personalize your check** under the input:

- **Your GitHub username** — when an issue is assigned *only* to you, the result says **Assigned to you** instead of **Taken**. Saved in this browser's `localStorage`.
- **GitHub token** — raises GitHub's request limit from 60 to 5,000 requests per hour. Saved in this tab's `sessionStorage` only, and sent only to `api.github.com`. A classic token with **no scopes** is enough for public data. Create one at <https://github.com/settings/tokens/new>.

Your username, token, and recent checks are never sent anywhere except GitHub. There is no backend and no analytics.

### Recent checks

The last five checks are saved in your browser so you can click one to check it again. Use **Clear history** to remove them.

## A note about GitHub's rate limit

GitHub's public API allows **60 unauthenticated requests per hour per IP address**. One check uses about 3–4 requests (the issue, the repository, and the newest comment if there are comments). That means roughly 15–20 checks before the limit runs out — and shared networks can use it up faster.

The app shows how many requests are left under the checker and explains what to do when the limit is reached. Adding a free token in settings raises the limit to 5,000 requests per hour. The token stays in the current browser tab and is never saved to disk or put in the URL.

## Project structure

```text
.
├── index.html        # Page structure and inline SVG icons
├── styles.css        # All styling, responsive layout, and status colors
├── app.js            # URL parsing, verdict rules, GitHub API calls, and UI logic
├── tests/
│   └── rules.test.js # Optional rule tests (Node.js built-in test runner)
└── README.md
```

Want to verify the rules after making a change? With Node.js 18 or newer, run:

```bash
node --test tests/rules.test.js
```

There is nothing to install — the tests use Node's built-in test runner and cover link parsing plus every verdict path.

### How a check works

1. `parseIssueInput()` turns the pasted link or `owner/repo#123` shorthand into `{ owner, repo, number }`.
2. `fetchIssueBundle()` calls the GitHub REST API:
   - `GET /repos/{owner}/{repo}/issues/{number}`
   - `GET /repos/{owner}/{repo}`
   - `GET /repos/{owner}/{repo}/issues/{number}/comments` (only the last page, 100 comments per page, and only if comments exist)
3. `evaluateIssue()` applies the rules above.
4. `buildVerdict()`, `buildSignals()`, and `renderResult()` fill the result card, issue preview, and project steward panel.
5. Errors are translated into plain-language cards: not found, private repo, pull request link, invalid token, rate limit, network failure, or GitHub server error.

Issue titles, descriptions, labels, and comments are always inserted with `textContent`, never with `innerHTML`, so HTML in a GitHub issue is displayed as text rather than run by the page.

## Make it yours

- **Change the inactivity window:** edit `INACTIVE_DAYS` near the top of `app.js`. If you change it, also update the “3 days” wording in `index.html` so the page and the code agree.
- **Change the colors:** all status colors are CSS variables at the top of `styles.css` (`--c-available`, `--c-taken`, `--c-inactive`, `--c-yours`, `--c-closed`).
- **Change the example issues:** edit the three `data-example` buttons in `index.html`.

## Limitations (and why the verdict is a guide)

- The tool does not check linked pull requests, so it may say an issue is available even when someone has already submitted a fix.
- It can show "Active" even when the assigned person has not worked on the issue for years, because someone recently added a comment.
- **Taken** is based on GitHub's **assignee field**. Someone saying “I'd like to work on this” in a comment does not mark an issue as taken, because that field cannot be verified automatically. Always read the latest comments.
- **Inactive** is based on the newest comment (or the opening time if there are no comments). Label changes, edits to the issue body, and other metadata updates do not count as replies.
- Only **public** issues are visible without signing in. Private issues return “Issue not found”.
- GitHub data can be delayed or changed at any moment — maintainers can reassign, close, or reopen issues right after you check.
- This tool is a helper, not a guarantee. Be kind in issue threads and ask the maintainers before starting significant work.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| “GitHub request limit reached” | Wait for the reset time shown in the message, or add a GitHub token in optional settings. |
| “Issue not found” | Check the link. Private issues and issues in organizations that hide their issue list can't be read without access. |
| “Token not accepted” | Remove or replace the token in optional settings. |
| “Connection problem” | Check your internet connection, or try disabling a privacy extension that blocks requests to `api.github.com`. |
| “That’s a pull request” | Use a link containing `/issues/`, not `/pull/`. |
