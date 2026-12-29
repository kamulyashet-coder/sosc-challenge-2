/* =========================================================
   Good First Issue Checker — app logic
   Plain JavaScript. No framework, no build step.

   The rules:
   1. Closed issue                         -> Closed
   2. Assigned to someone other than you   -> Taken
   3. Assigned only to you (if you set it) -> Assigned to you
   4. Unassigned + no new comment 3+ days  -> Inactive
   5. Open + unassigned + active           -> Likely available

   "Activity" means the newest comment, or the issue's opening
   time when it has no comments yet.
   ========================================================= */

(() => {
  'use strict';

  const API_ROOT = 'https://api.github.com';
  const INACTIVE_DAYS = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const INACTIVE_MS = INACTIVE_DAYS * DAY_MS;
  const MAX_RECENT = 5;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const BASE_TITLE = 'Good First Issue Checker';
  const BROWSE_URL = 'https://github.com/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22%20no%3Aassignee';

  const STORAGE_KEYS = {
    viewer: 'gfi-checker:viewer',
    token: 'gfi-checker:token',
    recent: 'gfi-checker:recent',
  };

  const ALLOWED_STATUSES = new Set(['available', 'taken', 'inactive', 'yours', 'closed']);

  const STATUS_META = {
    available: { stampLabel: 'Available', icon: 'check' },
    taken: { stampLabel: 'Taken', icon: 'x' },
    inactive: { stampLabel: 'Inactive', icon: 'clock' },
    yours: { stampLabel: 'Yours', icon: 'user-check' },
    closed: { stampLabel: 'Closed', icon: 'slash' },
  };

  const REDUCED_MOTION = Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  const state = {
    loading: false,
    lastRaw: '',
    recent: [],
    viewer: '',
    token: '',
    rateLimit: null,
  };

  let els = {};

  /* ---------------------------------------------------------
     Small helpers
     --------------------------------------------------------- */

  function byId(id) {
    return document.getElementById(id);
  }

  function iconSvg(name, className = 'icon') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#icon-${name}`);
    svg.appendChild(use);
    return svg;
  }

  function normalizeWhitespace(text) {
    // One line per break keeps the plain-text preview compact and readable.
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n+/g, '\n')
      .trim();
  }

  function cleanExcerpt(text, limit) {
    const normalized = normalizeWhitespace(text);
    if (!normalized) return '';
    if (normalized.length <= limit) return normalized;
    const cut = normalized.slice(0, limit);
    const lastSpace = cut.lastIndexOf(' ');
    const safeCut = lastSpace > limit * 0.65 ? cut.slice(0, lastSpace) : cut;
    return `${safeCut.trimEnd()}…`;
  }

  function plural(count, word) {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
  }

  function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : '—';
  }

  function relativeTime(iso, now = Date.now()) {
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return 'recently';
    const diff = Math.max(0, now - then);
    if (diff < 45 * 1000) return 'just now';
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30.4375);
    if (months < 12) return `${months}mo ago`;
    return `${Math.floor(days / 365.25)}y ago`;
  }

  function formatFullDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatClock(timestamp) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function normalizeViewer(value) {
    return String(value || '').trim().replace(/^@+/, '');
  }

  function formatPeople(logins) {
    const unique = [...new Set(logins)];
    const handles = unique.map((login) => `@${login}`);
    if (handles.length === 1) return handles[0];
    if (handles.length === 2) return `${handles[0]} and ${handles[1]}`;
    const others = handles.length - 2;
    return `${handles.slice(0, 2).join(', ')} and ${others} other${others === 1 ? '' : 's'}`;
  }

  function closedReasonPhrase(reason) {
    if (reason === 'completed') return 'closed as completed';
    if (reason === 'not_planned') return 'closed as not planned';
    if (reason === 'duplicate') return 'closed as a duplicate';
    return 'closed';
  }

  function closedStateLabel(reason) {
    if (reason === 'completed') return 'Closed as completed';
    if (reason === 'not_planned') return 'Closed as not planned';
    if (reason === 'duplicate') return 'Closed as a duplicate';
    return 'Closed on GitHub';
  }

  function buildIssueUrl(repoFullName, number) {
    return `https://github.com/${repoFullName}/issues/${number}`;
  }

  function avatarUrl(login, size = 96) {
    return `https://github.com/${encodeURIComponent(login)}.png?size=${size}`;
  }

  function profileUrl(login) {
    return `https://github.com/${encodeURIComponent(login)}`;
  }

  /* ---------------------------------------------------------
     Parse an issue link or shorthand
     --------------------------------------------------------- */

  function parseIssueInput(raw) {
    const cleaned = String(raw || '').trim().replace(/^<|>$/g, '').trim();

    if (!cleaned) {
      return { error: 'Paste a GitHub issue link first.' };
    }

    const prMatch = cleaned.match(
      /^(?:https?:\/\/)?(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/i
    );
    if (prMatch) {
      return {
        error: 'That’s a pull request link, not an issue. Paste a link that contains /issues/ instead.',
      };
    }

    let match = cleaned.match(
      /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/issues\/(\d+)(?:[/?#]\S*)?$/i
    );

    if (!match) {
      match = cleaned.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)#(\d+)$/);
    }

    if (!match) {
      if (/github\.com\/[^/\s]+\/[^/\s]+\/issues\/?(\?|#|$)/i.test(cleaned)) {
        return {
          error: 'That’s the issue list, not one issue. Open a specific issue and paste its link (it ends with /issues/123).',
        };
      }
      return {
        error: 'That doesn’t look like a GitHub issue link. Try https://github.com/owner/repo/issues/123 or owner/repo#123.',
      };
    }

    const owner = match[1];
    const repo = match[2];
    const number = Number(match[3]);

    if (!Number.isSafeInteger(number) || number < 1) {
      return { error: 'Issue numbers need to be positive, like /issues/123.' };
    }
    if (!owner || !repo || repo === '.' || repo === '..') {
      return { error: 'That link is missing a valid owner or repository name.' };
    }

    return {
      owner,
      repo,
      number,
      canonicalUrl: buildIssueUrl(`${owner}/${repo}`, number),
    };
  }

  /* ---------------------------------------------------------
     The verdict rules (pure functions — easy to test)
     --------------------------------------------------------- */

  function evaluateIssue({ issue, latestComment, viewer, now = Date.now() }) {
    const viewerLogin = normalizeViewer(viewer);
    const viewerLower = viewerLogin.toLowerCase();

    const assignees = (Array.isArray(issue.assignees) ? issue.assignees : [])
      .map((person) => (person && typeof person.login === 'string' ? person.login : ''))
      .filter(Boolean);

    const otherAssignees = assignees.filter((login) => login.toLowerCase() !== viewerLower);
    const assignedToViewerOnly =
      viewerLower !== '' && assignees.length > 0 && otherAssignees.length === 0;

    const isOpen = issue.state === 'open';
    const commentsCount = Number(issue.comments) || 0;
    const lastActivityAt =
      latestComment && latestComment.created_at ? latestComment.created_at : issue.created_at;
    const lastActivityMs = new Date(lastActivityAt).getTime();
    const ageMs = Number.isFinite(lastActivityMs) ? Math.max(0, now - lastActivityMs) : 0;
    const inactive = ageMs >= INACTIVE_MS;
    const inactiveDays = inactive ? Math.max(INACTIVE_DAYS, Math.floor(ageMs / DAY_MS)) : 0;

    let key;
    if (!isOpen) {
      key = 'closed';
    } else if (assignedToViewerOnly) {
      key = 'yours';
    } else if (assignees.length > 0) {
      key = 'taken';
    } else if (inactive) {
      key = 'inactive';
    } else {
      key = 'available';
    }

    return {
      key,
      isOpen,
      assignees,
      otherAssignees,
      assignedToViewerOnly,
      viewerLogin,
      inactive,
      inactiveDays,
      ageMs,
      lastActivityAt,
      latestComment: latestComment || null,
      commentsCount,
    };
  }

  function buildVerdict(issue, ev, issueUrl) {
    const meta = STATUS_META[ev.key];
    const base = {
      key: ev.key,
      stampLabel: meta.stampLabel,
      icon: meta.icon,
      inactive: ev.inactive,
    };

    if (ev.key === 'available') {
      return {
        ...base,
        title: 'Likely available',
        badge: 'Available',
        summary:
          'It’s open, nobody is assigned, and it’s still within the 3-day activity window. It looks like a fair issue to ask about.',
        advice: {
          title: 'Worth a closer look',
          text: 'Read the whole thread and check that nobody has already said they’re taking it. Then leave a short comment saying you’d like to work on it and how you plan to start.',
          linkText: 'Open the issue',
          link: issueUrl,
        },
      };
    }

    if (ev.key === 'taken') {
      const people = formatPeople(ev.assignees);
      const verb = ev.assignees.length === 1 ? 'is' : 'are';
      const quiet = ev.inactive
        ? ` It has also had no new comments for ${plural(ev.inactiveDays, 'day')}.`
        : '';

      return {
        ...base,
        title: 'Already taken',
        badge: ev.inactive ? 'Taken · quiet' : 'Taken',
        summary: `${people} ${verb} assigned to this issue, so it’s already claimed.${quiet}`,
        advice: ev.inactive
          ? {
              title: 'This one looks stuck',
              text: `It’s assigned to someone else and has gone quiet for ${plural(ev.inactiveDays, 'day')}. That usually isn’t a quick win — better to look for an active, unassigned issue.`,
              linkText: 'Find unassigned issues',
              link: BROWSE_URL,
            }
          : {
              title: 'Look for another issue',
              text: 'Someone else is already assigned, so piling on rarely helps. Look for an open issue with no assignee instead.',
              linkText: 'Find unassigned issues',
              link: BROWSE_URL,
            },
      };
    }

    if (ev.key === 'yours') {
      if (ev.inactive) {
        return {
          ...base,
          title: 'Assigned to you',
          badge: 'Yours · quiet',
          summary: `This issue is assigned only to you, but it’s had no new comments for ${plural(ev.inactiveDays, 'day')}. It may need a nudge.`,
          advice: {
            title: 'Check in on this one',
            text: `It’s yours, but the thread has been quiet for ${plural(ev.inactiveDays, 'day')}. A quick status update can keep it moving — or ask the maintainer to unassign you if you’ve moved on.`,
            linkText: 'Open the issue',
            link: issueUrl,
          },
        };
      }

      return {
        ...base,
        title: 'Assigned to you',
        badge: 'Yours',
        summary:
          'This issue is assigned only to you, so we’re not counting it as taken by someone else. It’s open and active.',
        advice: {
          title: 'It’s yours to work on',
          text: 'You’re the only assignee. If you’re ready to start, leave a brief comment with your plan. If not, ask the maintainer to unassign you so someone else can pick it up.',
          linkText: 'Open the issue',
          link: issueUrl,
        },
      };
    }

    if (ev.key === 'inactive') {
      return {
        ...base,
        title: 'Inactive',
        badge: 'Inactive',
        summary: `Nobody is assigned, but this issue has had no new comments for ${plural(ev.inactiveDays, 'day')}. The thread has gone quiet, so treat it with care.`,
        advice: {
          title: 'A polite nudge could help',
          text: `No one is assigned and the thread has been quiet for ${plural(ev.inactiveDays, 'day')}. Read the history, then leave one friendly follow-up. If there’s still no reply, move on to another issue.`,
          linkText: 'Open the issue',
          link: issueUrl,
        },
      };
    }

    return {
      ...base,
      title: 'Closed',
      badge: 'Closed',
      summary: `This issue is ${closedReasonPhrase(issue.state_reason)}. It isn’t open for a new claim.`,
      advice: {
        title: 'This one is closed',
        text: 'Closed issues aren’t available to claim. Search for an open, unassigned good first issue instead.',
        linkText: 'Find unassigned issues',
        link: BROWSE_URL,
      },
    };
  }

  function buildSignals(issue, ev) {
    let claim;

    if (ev.assignees.length > 0) {
      const people = formatPeople(ev.assignees);
      if (ev.assignedToViewerOnly) {
        claim = {
          tone: ev.isOpen ? 'info' : 'neutral',
          icon: 'user-check',
          value: 'Assigned to you',
          detail: 'Your username is the only assignee.',
        };
      } else {
        claim = {
          tone: ev.isOpen ? 'bad' : 'neutral',
          icon: 'user',
          value: `Assigned to ${people}`,
          detail:
            ev.assignees.length > 1
              ? 'Other contributors are listed as assignees.'
              : 'Another contributor is listed as assignee.',
        };
      }
    } else {
      claim = {
        tone: ev.isOpen ? 'good' : 'neutral',
        icon: 'user',
        value: 'Unassigned',
        detail: 'No one is assigned to this issue yet.',
      };
    }

    let activity;
    if (ev.latestComment) {
      const lastReply = relativeTime(ev.latestComment.created_at);
      activity = ev.inactive
        ? {
            tone: 'warn',
            icon: 'clock',
            value: `Quiet for ${plural(ev.inactiveDays, 'day')}`,
            detail: `Last reply ${lastReply}. Past the 3-day limit.`,
          }
        : {
            tone: 'good',
            icon: 'message',
            value: 'Active',
            detail: `Last reply ${lastReply}. Within the 3-day window.`,
          };
    } else if (ev.inactive) {
      activity = {
        tone: 'warn',
        icon: 'clock',
        value: `Quiet for ${plural(ev.inactiveDays, 'day')}`,
        detail: `No replies since it opened ${relativeTime(issue.created_at)}. Past the 3-day limit.`,
      };
    } else {
      activity = {
        tone: 'good',
        icon: 'message',
        value: 'Active',
        detail: `No replies yet. Opened ${relativeTime(issue.created_at)}, inside the first 3 days.`,
      };
    }

    const stateSignal = ev.isOpen
      ? {
          tone: 'good',
          icon: 'issue',
          value: 'Open',
          detail: 'The issue is still open on GitHub.',
        }
      : {
          tone: 'neutral',
          icon: 'slash',
          value: 'Closed',
          detail: `${closedStateLabel(issue.state_reason)}.`,
        };

    return { claim, activity, state: stateSignal };
  }

  /* ---------------------------------------------------------
     Storage (never let a blocked storage break the app)
     --------------------------------------------------------- */

  function readStorage(storage, key) {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    try {
      storage.setItem(key, value);
    } catch {
      /* Private mode or full storage: the app still works for this visit. */
    }
  }

  function removeStorage(storage, key) {
    try {
      storage.removeItem(key);
    } catch {
      /* Ignore. */
    }
  }

  function loadRecent() {
    try {
      const raw = JSON.parse(readStorage(localStorage, STORAGE_KEYS.recent) || '[]');
      if (!Array.isArray(raw)) return [];

      return raw
        .filter((item) => {
          return (
            item &&
            typeof item.url === 'string' &&
            parseIssueInput(item.url).error === undefined &&
            typeof item.repoLabel === 'string' &&
            typeof item.title === 'string' &&
            typeof item.badge === 'string' &&
            typeof item.checkedAt === 'number' &&
            Number.isFinite(item.checkedAt) &&
            ALLOWED_STATUSES.has(item.statusKey)
          );
        })
        .slice(0, MAX_RECENT)
        .map((item) => ({
          url: item.url,
          repoLabel: item.repoLabel.slice(0, 120),
          title: item.title.slice(0, 300),
          statusKey: item.statusKey,
          badge: item.badge.slice(0, 40),
          checkedAt: item.checkedAt,
        }));
    } catch {
      return [];
    }
  }

  function saveRecent() {
    writeStorage(localStorage, STORAGE_KEYS.recent, JSON.stringify(state.recent));
  }

  function addRecent(entry) {
    const entryUrl = entry.url.toLowerCase();
    state.recent = [entry, ...state.recent.filter((item) => item.url.toLowerCase() !== entryUrl)].slice(
      0,
      MAX_RECENT
    );
    saveRecent();
    renderRecent();
  }

  /* ---------------------------------------------------------
     GitHub API
     --------------------------------------------------------- */

  class AppError extends Error {
    constructor(kind, title, message, options = {}) {
      super(message);
      this.name = 'AppError';
      this.kind = kind;
      this.title = title;
      this.showSettings = Boolean(options.showSettings);
    }
  }

  function apiHeaders(token) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  function readRateLimit(headers) {
    const remaining = Number(headers.get('x-ratelimit-remaining'));
    const limit = Number(headers.get('x-ratelimit-limit'));
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000;

    if (Number.isFinite(remaining) && Number.isFinite(limit) && limit > 0) {
      state.rateLimit = {
        remaining,
        limit,
        reset: Number.isFinite(reset) ? reset : 0,
      };
      renderRateMeter();
    }
  }

  async function buildApiError(response) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    const status = response.status;
    const apiMessage = payload && typeof payload.message === 'string' ? payload.message : '';
    const remaining = response.headers.get('x-ratelimit-remaining');
    const resetMs = Number(response.headers.get('x-ratelimit-reset')) * 1000;
    const retryAfterSeconds = Number(response.headers.get('retry-after'));

    const isRateLimit =
      status === 429 ||
      (status === 403 && (remaining === '0' || /rate limit/i.test(apiMessage)));

    if (isRateLimit) {
      let when = '';
      if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
        when = ` Try again after ${formatClock(Date.now() + retryAfterSeconds * 1000)}.`;
      } else if (Number.isFinite(resetMs) && resetMs > 0) {
        when = ` It resets around ${formatClock(resetMs)}.`;
      }
      return new AppError(
        'rate-limit',
        'GitHub request limit reached',
        `GitHub’s request limit for this connection is used up.${when} Add a free GitHub token in optional settings to raise the limit to 5,000 requests an hour.`,
        { showSettings: true }
      );
    }

    if (status === 404) {
      return new AppError(
        'not-found',
        'Issue not found',
        'We couldn’t find that issue. Double-check the link — or it may belong to a private repository or an organization that hides its issues.'
      );
    }

    if (status === 410) {
      return new AppError(
        'gone',
        'Issue unavailable',
        'GitHub says this issue was deleted or moved, so there’s nothing to check.'
      );
    }

    if (status === 401) {
      return new AppError(
        'auth',
        'Token not accepted',
        'GitHub rejected your token. Remove or replace it in optional settings, then try again.',
        { showSettings: true }
      );
    }

    if (status === 403) {
      return new AppError(
        'forbidden',
        'GitHub said no',
        'GitHub refused this request. If you added a token, check its permissions; otherwise wait a moment and try again.',
        { showSettings: true }
      );
    }

    if (status >= 500) {
      return new AppError(
        'server',
        'GitHub is having a moment',
        'GitHub returned a server error. Please try again in a few seconds.'
      );
    }

    return new AppError(
      'unknown',
      'Unexpected response',
      `GitHub returned an unexpected response (${status}). Please try again.`
    );
  }

  async function githubGet(path, token) {
    let response;
    try {
      response = await fetch(`${API_ROOT}${path}`, {
        headers: apiHeaders(token),
        cache: 'no-store',
      });
    } catch {
      throw new AppError(
        'network',
        'Connection problem',
        'Couldn’t reach GitHub. Check your internet connection or any privacy extension, then try again.'
      );
    }

    readRateLimit(response.headers);

    if (!response.ok) {
      throw await buildApiError(response);
    }

    try {
      return { data: await response.json(), headers: response.headers };
    } catch {
      throw new AppError(
        'unknown',
        'Unexpected response',
        'GitHub sent a response we couldn’t read. Please try again.'
      );
    }
  }

  async function fetchLatestComment(ref, commentCount, token) {
    if (commentCount <= 0) return null;

    const perPage = 100;
    const page = Math.max(1, Math.ceil(commentCount / perPage));
    const path = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues/${ref.number}/comments`;

    let result = await githubGet(`${path}?per_page=${perPage}&page=${page}`, token);
    let comments = Array.isArray(result.data) ? result.data : [];

    // If comments were deleted between requests, this page can be empty. Step back one page.
    if (comments.length === 0 && page > 1) {
      result = await githubGet(`${path}?per_page=${perPage}&page=${page - 1}`, token);
      comments = Array.isArray(result.data) ? result.data : [];
    }

    return comments.length ? comments[comments.length - 1] : null;
  }

  async function fetchIssueBundle(ref, token) {
    const repoPath = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
    const issueResult = await githubGet(`${repoPath}/issues/${ref.number}`, token);
    const issue = issueResult.data;

    if (!issue || typeof issue !== 'object') {
      throw new AppError(
        'unknown',
        'Unexpected response',
        'GitHub didn’t return an issue for that link. Please try again.'
      );
    }

    if (issue.pull_request) {
      throw new AppError(
        'pull-request',
        'That’s a pull request',
        'That link points to a pull request, not an issue. Paste a link that contains /issues/ and try again.'
      );
    }

    const [repoResult, latestComment] = await Promise.all([
      githubGet(repoPath, token),
      fetchLatestComment(ref, Number(issue.comments) || 0, token),
    ]);

    return { issue, repo: repoResult.data, latestComment };
  }

  /* ---------------------------------------------------------
     Rendering
     --------------------------------------------------------- */

  function setAvatar(img, login, size) {
    img.style.visibility = '';
    img.onerror = () => {
      img.style.visibility = 'hidden';
    };
    img.src = avatarUrl(login, size);
    img.alt = '';
  }

  function renderRateMeter() {
    if (!state.rateLimit) {
      els.rateMeter.hidden = true;
      return;
    }

    const { remaining, limit, reset } = state.rateLimit;
    const resetText = reset ? ` Resets around ${formatClock(reset)}.` : '';
    els.rateText.textContent = `${formatNumber(remaining)} of ${formatNumber(limit)} GitHub requests left this hour.${resetText}`;
    els.rateMeter.dataset.low = String(remaining <= 5 || (limit >= 1000 && remaining <= 50));
    els.rateMeter.title = reset ? `Your limit resets at ${formatClock(reset)}.` : '';
    els.rateMeter.hidden = false;
  }

  function renderSignal(target, signal) {
    target.root.dataset.tone = signal.tone;
    target.use.setAttribute('href', `#icon-${signal.icon}`);
    target.value.textContent = signal.value;
    target.detail.textContent = signal.detail;
  }

  function renderLabels(labels) {
    els.issueLabels.replaceChildren();

    const valid = (Array.isArray(labels) ? labels : []).filter(
      (label) => label && typeof label.name === 'string' && label.name.trim()
    );

    els.issueLabels.hidden = valid.length === 0;
    const shown = valid.slice(0, 7);

    shown.forEach((label) => {
      const chip = document.createElement('span');
      chip.className = 'label-chip';

      const dot = document.createElement('span');
      dot.className = 'label-dot';
      const color = String(label.color || '').match(/^[0-9a-fA-F]{6}$/);
      if (color) dot.style.background = `#${color[0]}`;

      const name = document.createElement('span');
      name.textContent = label.name;

      chip.append(dot, name);
      els.issueLabels.append(chip);
    });

    if (valid.length > shown.length) {
      const more = document.createElement('span');
      more.className = 'label-chip';
      more.textContent = `+${valid.length - shown.length} more`;
      els.issueLabels.append(more);
    }
  }

  function renderReply(latestComment, commentsCount, issueUrl) {
    if (latestComment) {
      const login =
        latestComment.user && typeof latestComment.user.login === 'string'
          ? latestComment.user.login
          : 'ghost';

      setAvatar(els.replyAvatar, login, 64);
      els.replyAuthor.textContent = `@${login}`;
      els.replyAuthor.href = profileUrl(login);
      els.replyTime.textContent = `replied ${relativeTime(latestComment.created_at)}`;
      els.replyTime.title = formatFullDate(latestComment.created_at);
      els.replyBody.textContent =
        cleanExcerpt(latestComment.body, 380) || 'This reply has no text.';

      els.replyContent.hidden = false;
      els.replyEmpty.hidden = true;
      els.replyLink.hidden = false;
      els.replyLink.href = `${issueUrl}#issuecomment-${latestComment.id}`;
      return;
    }

    els.replyContent.hidden = true;
    els.replyLink.hidden = true;
    els.replyEmpty.hidden = false;
    els.replyEmpty.textContent =
      commentsCount > 0
        ? 'Comments exist, but we couldn’t load the latest reply. Open the issue to read the thread.'
        : 'No one has commented on this issue yet.';
  }

  function renderResult({ issue, repo, latestComment, ev, verdict, signals, ref }) {
    const repoFull = repo.full_name || `${ref.owner}/${ref.repo}`;
    const issueUrl = buildIssueUrl(repoFull, issue.number);
    const ownerLogin =
      repo.owner && typeof repo.owner.login === 'string' ? repo.owner.login : ref.owner;
    const ownerIsOrg = repo.owner && repo.owner.type === 'Organization';
    const authorLogin =
      issue.user && typeof issue.user.login === 'string' ? issue.user.login : 'ghost';

    // Verdict
    els.result.dataset.status = verdict.key;
    els.verdictRepo.textContent = `${repoFull} #${issue.number}`;
    els.verdictTitle.textContent = verdict.title;
    els.verdictSummary.textContent = verdict.summary;
    els.verdictIconUse.setAttribute('href', `#icon-${verdict.icon}`);
    els.verdictStampLabel.textContent = verdict.stampLabel;
    els.verdictTime.textContent = `Checked at ${formatClock(Date.now())}`;

    // Signals
    renderSignal(els.signalClaim, signals.claim);
    renderSignal(els.signalActivity, signals.activity);
    renderSignal(els.signalState, signals.state);

    // Advice
    els.adviceTitle.textContent = verdict.advice.title;
    els.adviceText.textContent = verdict.advice.text;
    els.adviceLinkText.textContent = verdict.advice.linkText;
    els.adviceLink.href = verdict.advice.link;

    // Issue panel
    els.issueLink.href = issueUrl;
    els.issueRepoLabel.textContent = `${repoFull} · #${issue.number}`;
    els.issueTitle.textContent = issue.title || 'Untitled issue';
    els.issueAuthorLink.textContent = `@${authorLogin}`;
    els.issueAuthorLink.href = profileUrl(authorLogin);
    setAvatar(els.issueAuthorAvatar, authorLogin, 64);
    els.issueOpened.textContent = `opened ${relativeTime(issue.created_at)}`;
    els.issueOpened.title = formatFullDate(issue.created_at);
    renderLabels(issue.labels);

    const body = cleanExcerpt(issue.body, 2500);
    els.issueBody.textContent = body || 'No description was provided for this issue.';
    const isLong = body.length > 360 || body.split('\n').length > 7;
    els.issueBody.classList.toggle('is-clamped', isLong);
    els.bodyToggle.hidden = !isLong;
    els.bodyToggle.textContent = 'Show more';
    els.bodyToggle.setAttribute('aria-expanded', 'false');

    renderReply(latestComment, ev.commentsCount, issueUrl);

    // Project steward panel
    els.repoLink.href = `https://github.com/${repoFull}`;
    els.ownerLink.textContent = `@${ownerLogin}`;
    els.ownerLink.href = profileUrl(ownerLogin);
    els.ownerType.textContent = ownerIsOrg ? 'Organization account' : 'Individual maintainer';
    setAvatar(els.ownerAvatar, ownerLogin, 96);
    els.repoDescription.textContent = repo.description
      ? normalizeWhitespace(repo.description)
      : 'No project description provided.';
    els.repoStars.textContent = formatNumber(repo.stargazers_count);
    els.repoForks.textContent = formatNumber(repo.forks_count);
    els.repoOpen.textContent = formatNumber(repo.open_issues_count);

    if (repo.pushed_at) {
      const pushedMs = new Date(repo.pushed_at).getTime();
      const isQuiet = Number.isFinite(pushedMs) && Date.now() - pushedMs > 180 * DAY_MS;
      els.repoPushed.textContent = `Last push ${relativeTime(repo.pushed_at)}${
        isQuiet ? ' — the project has been quiet lately.' : ''
      }`;
      els.repoPushed.title = `Last push on ${formatFullDate(repo.pushed_at)}`;
    } else {
      els.repoPushed.textContent = 'No push activity recorded.';
      els.repoPushed.title = '';
    }
    els.archivedBanner.hidden = !repo.archived;
  }

  function renderRecent() {
    els.recentList.replaceChildren();
    els.recentSection.hidden = state.recent.length === 0;

    state.recent.forEach((item) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recent-item';
      button.dataset.status = item.statusKey;
      button.dataset.url = item.url;
      button.setAttribute(
        'aria-label',
        `Check ${item.repoLabel} again. Last result: ${item.badge}. ${item.title}`
      );

      const dot = document.createElement('span');
      dot.className = 'recent-dot';
      dot.setAttribute('aria-hidden', 'true');

      const main = document.createElement('span');
      main.className = 'recent-main';
      const status = document.createElement('span');
      status.className = 'recent-status';
      status.textContent = item.badge;
      const title = document.createElement('span');
      title.className = 'recent-title';
      title.textContent = item.title;
      main.append(status, title);

      const meta = document.createElement('span');
      meta.className = 'recent-meta';
      const repoLabel = document.createElement('span');
      repoLabel.className = 'recent-repo';
      repoLabel.textContent = item.repoLabel;
      const time = document.createElement('span');
      time.className = 'recent-time';
      time.textContent = `checked ${relativeTime(new Date(item.checkedAt).toISOString())}`;
      meta.append(repoLabel, time);

      const arrow = iconSvg('arrow', 'icon recent-arrow');
      button.append(dot, main, meta, arrow);
      li.append(button);
      els.recentList.append(li);
    });
  }

  /* ---------------------------------------------------------
     UI state transitions
     --------------------------------------------------------- */

  function showOnly(view) {
    els.loadingState.hidden = view !== 'loading';
    els.errorState.hidden = view !== 'error';
    els.result.hidden = view !== 'result';
  }

  function setLoading(loading) {
    state.loading = loading;
    els.checkButton.disabled = loading;
    els.checkButton.classList.toggle('is-loading', loading);
    els.checkButton.setAttribute('aria-busy', String(loading));
    els.checkButton.querySelector('.btn-label').textContent = loading ? 'Checking…' : 'Check issue';
  }

  function showInputError(message) {
    els.inputError.textContent = message || '';
    els.inputError.hidden = !message;
    els.input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }

  function showError(error) {
    els.errorTitle.textContent = error.title;
    els.errorMessage.textContent = error.message;
    els.errorSettingsButton.hidden = !error.showSettings;
  }

  function scrollToResults() {
    const target = !els.loadingState.hidden
      ? els.loadingState
      : !els.errorState.hidden
        ? els.errorState
        : !els.result.hidden
          ? els.result
          : null;

    if (!target) return;

    const rect = target.getBoundingClientRect();
    const isComfortablyVisible = rect.top >= 88 && rect.top <= window.innerHeight * 0.72;
    if (!isComfortablyVisible) {
      target.scrollIntoView({
        behavior: REDUCED_MOTION ? 'auto' : 'smooth',
        block: 'start',
      });
    }
  }

  function syncUrl(issueUrl) {
    try {
      const url = new URL(window.location.href);
      if (issueUrl) {
        url.searchParams.set('issue', issueUrl);
      } else {
        url.searchParams.delete('issue');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      /* file:// or sandboxed contexts may block history updates. */
    }
  }

  function announce(message) {
    els.announcer.textContent = '';
    window.setTimeout(() => {
      els.announcer.textContent = message;
    }, 40);
  }

  function updateViewerBadge() {
    const viewer = normalizeViewer(els.viewerInput.value);
    els.viewerBadge.hidden = !viewer;
    els.viewerBadge.textContent = viewer ? `@${viewer}` : '';
  }

  /* ---------------------------------------------------------
     The main check flow
     --------------------------------------------------------- */

  async function runCheck(rawInput) {
    if (state.loading) return;

    const raw = typeof rawInput === 'string' ? rawInput : els.input.value;
    state.lastRaw = raw;

    const parsed = parseIssueInput(raw);
    if (parsed.error) {
      showInputError(parsed.error);
      showOnly(null);
      syncUrl(null);
      document.title = BASE_TITLE;
      els.input.focus();
      return;
    }

    showInputError('');
    const token = els.tokenInput.value.trim();
    const viewer = normalizeViewer(els.viewerInput.value);

    setLoading(true);
    showOnly('loading');
    scrollToResults();
    announce('Checking the issue on GitHub.');

    try {
      const { issue, repo, latestComment } = await fetchIssueBundle(parsed, token);
      const now = Date.now();
      const ev = evaluateIssue({ issue, latestComment, viewer, now });
      const repoFull = repo.full_name || `${parsed.owner}/${parsed.repo}`;
      const issueUrl = buildIssueUrl(repoFull, issue.number);
      const verdict = buildVerdict(issue, ev, issueUrl);
      const signals = buildSignals(issue, ev);

      renderResult({ issue, repo, latestComment, ev, verdict, signals, ref: parsed });

      els.input.value = issueUrl;
      syncUrl(issueUrl);
      showOnly('result');

      addRecent({
        url: issueUrl,
        repoLabel: `${repoFull} #${issue.number}`,
        title: issue.title || 'Untitled issue',
        statusKey: verdict.key,
        badge: verdict.badge,
        checkedAt: now,
      });

      document.title = `${verdict.badge} · ${repoFull} #${issue.number} — ${BASE_TITLE}`;
      announce(`${verdict.title}. ${verdict.summary}`);
      scrollToResults();
      els.result.focus({ preventScroll: true });
    } catch (error) {
      const appError =
        error instanceof AppError
          ? error
          : new AppError(
              'unknown',
              'Unexpected error',
              'Something went wrong while checking that issue. Please try again.'
            );

      showError(appError);
      showOnly('error');
      syncUrl(null);
      document.title = BASE_TITLE;
      scrollToResults();
      els.errorState.focus({ preventScroll: true });
      announce(`${appError.title}. ${appError.message}`);
    } finally {
      setLoading(false);
    }
  }

  function checkFromShortcut(url) {
    if (state.loading) return;
    els.input.value = url;
    runCheck(url);
  }

  function openSettingsForError() {
    els.settings.open = true;
    els.settings.scrollIntoView({
      behavior: REDUCED_MOTION ? 'auto' : 'smooth',
      block: 'center',
    });
    window.setTimeout(
      () => {
        els.tokenInput.focus({ preventScroll: true });
      },
      REDUCED_MOTION ? 0 : 320
    );
  }

  /* ---------------------------------------------------------
     Settings
     --------------------------------------------------------- */

  function handleViewerChange(save) {
    const raw = els.viewerInput.value;
    const viewer = normalizeViewer(raw);

    if (save) {
      state.viewer = viewer;
      if (viewer) {
        writeStorage(localStorage, STORAGE_KEYS.viewer, viewer);
      } else {
        removeStorage(localStorage, STORAGE_KEYS.viewer);
      }
      updateViewerBadge();
    } else if (raw !== viewer) {
      els.viewerInput.value = viewer;
    }
  }

  function handleTokenChange(save) {
    const raw = els.tokenInput.value;
    const token = raw.trim();

    if (save) {
      state.token = token;
      if (token) {
        writeStorage(sessionStorage, STORAGE_KEYS.token, token);
      } else {
        removeStorage(sessionStorage, STORAGE_KEYS.token);
      }
    } else if (raw !== token) {
      els.tokenInput.value = token;
    }
  }

  function clearSettings() {
    els.viewerInput.value = '';
    els.tokenInput.value = '';
    state.viewer = '';
    state.token = '';
    state.rateLimit = null;

    removeStorage(localStorage, STORAGE_KEYS.viewer);
    removeStorage(sessionStorage, STORAGE_KEYS.token);

    updateViewerBadge();
    renderRateMeter();
    els.clearSettings.textContent = 'Cleared';
    els.clearSettings.disabled = true;
    announce('Saved username and token cleared.');
    window.setTimeout(() => {
      els.clearSettings.textContent = 'Clear saved details';
      els.clearSettings.disabled = false;
    }, 1500);
  }

  /* ---------------------------------------------------------
     Wiring
     --------------------------------------------------------- */

  function cacheElements() {
    els = {
      announcer: byId('announcer'),
      form: byId('check-form'),
      input: byId('issue-input'),
      checkButton: byId('check-button'),
      inputError: byId('input-error'),
      settings: byId('settings'),
      viewerBadge: byId('viewer-badge'),
      viewerInput: byId('viewer-input'),
      tokenInput: byId('token-input'),
      clearSettings: byId('clear-settings'),
      rateMeter: byId('rate-meter'),
      rateText: byId('rate-text'),

      loadingState: byId('loading-state'),
      errorState: byId('error-state'),
      errorTitle: byId('error-title'),
      errorMessage: byId('error-message'),
      retryButton: byId('retry-button'),
      errorSettingsButton: byId('error-settings-button'),

      result: byId('result'),
      verdictRepo: byId('verdict-repo'),
      verdictTitle: byId('verdict-title'),
      verdictSummary: byId('verdict-summary'),
      verdictIconUse: byId('verdict-icon-use'),
      verdictStampLabel: byId('verdict-stamp-label'),
      verdictTime: byId('verdict-time'),

      signalClaim: {
        root: byId('signal-claim'),
        use: byId('signal-claim-icon'),
        value: byId('signal-claim-value'),
        detail: byId('signal-claim-detail'),
      },
      signalActivity: {
        root: byId('signal-activity'),
        use: byId('signal-activity-icon'),
        value: byId('signal-activity-value'),
        detail: byId('signal-activity-detail'),
      },
      signalState: {
        root: byId('signal-state'),
        use: byId('signal-state-icon'),
        value: byId('signal-state-value'),
        detail: byId('signal-state-detail'),
      },

      adviceTitle: byId('advice-title'),
      adviceText: byId('advice-text'),
      adviceLink: byId('advice-link'),
      adviceLinkText: byId('advice-link-text'),

      issueLink: byId('issue-link'),
      issueRepoLabel: byId('issue-repo-label'),
      issueTitle: byId('issue-title'),
      issueAuthorAvatar: byId('issue-author-avatar'),
      issueAuthorLink: byId('issue-author-link'),
      issueOpened: byId('issue-opened'),
      issueLabels: byId('issue-labels'),
      issueBody: byId('issue-body'),
      bodyToggle: byId('body-toggle'),

      replyContent: byId('reply-content'),
      replyAvatar: byId('reply-avatar'),
      replyAuthor: byId('reply-author'),
      replyTime: byId('reply-time'),
      replyBody: byId('reply-body'),
      replyEmpty: byId('reply-empty'),
      replyLink: byId('reply-link'),

      repoLink: byId('repo-link'),
      ownerAvatar: byId('owner-avatar'),
      ownerLink: byId('owner-link'),
      ownerType: byId('owner-type'),
      repoDescription: byId('repo-description'),
      repoStars: byId('repo-stars'),
      repoForks: byId('repo-forks'),
      repoOpen: byId('repo-open'),
      repoPushed: byId('repo-pushed'),
      archivedBanner: byId('archived-banner'),

      recentSection: byId('recent-section'),
      recentList: byId('recent-list'),
      clearRecent: byId('clear-recent'),
    };
  }

  function bindEvents() {
    els.form.addEventListener('submit', (event) => {
      event.preventDefault();
      runCheck();
    });

    els.input.addEventListener('input', () => {
      if (!els.inputError.hidden) showInputError('');
    });

    document.querySelectorAll('.example-chip').forEach((button) => {
      button.addEventListener('click', () => {
        checkFromShortcut(button.dataset.example);
      });
    });

    els.recentList.addEventListener('click', (event) => {
      const button = event.target.closest('.recent-item');
      if (!button) return;
      checkFromShortcut(button.dataset.url);
    });

    els.clearRecent.addEventListener('click', () => {
      state.recent = [];
      removeStorage(localStorage, STORAGE_KEYS.recent);
      renderRecent();
      announce('Recent checks cleared.');
    });

    els.retryButton.addEventListener('click', () => {
      runCheck(state.lastRaw || els.input.value);
    });

    els.errorSettingsButton.addEventListener('click', openSettingsForError);

    els.viewerInput.addEventListener('input', () => handleViewerChange(true));
    els.viewerInput.addEventListener('blur', () => handleViewerChange(false));
    els.tokenInput.addEventListener('input', () => handleTokenChange(true));
    els.tokenInput.addEventListener('blur', () => handleTokenChange(false));
    els.clearSettings.addEventListener('click', clearSettings);

    els.bodyToggle.addEventListener('click', () => {
      const expanded = els.bodyToggle.getAttribute('aria-expanded') === 'true';
      els.issueBody.classList.toggle('is-clamped', expanded);
      els.bodyToggle.setAttribute('aria-expanded', String(!expanded));
      els.bodyToggle.textContent = expanded ? 'Show more' : 'Show less';
    });
  }

  function restoreSettings() {
    state.viewer = normalizeViewer(readStorage(localStorage, STORAGE_KEYS.viewer) || '');
    state.token = (readStorage(sessionStorage, STORAGE_KEYS.token) || '').trim();

    els.viewerInput.value = state.viewer;
    els.tokenInput.value = state.token;
    updateViewerBadge();
  }

  function init() {
    cacheElements();
    restoreSettings();
    state.recent = loadRecent();
    renderRecent();
    bindEvents();

    const params = new URLSearchParams(window.location.search);
    const sharedIssue = params.get('issue');
    if (sharedIssue) {
      els.input.value = sharedIssue;
      runCheck(sharedIssue);
    }
  }

  // Small test hook for Node: lets tests exercise the pure rules without a browser.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseIssueInput,
      evaluateIssue,
      buildVerdict,
      buildSignals,
      INACTIVE_DAYS,
      INACTIVE_MS,
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
