// Run with: node --test tests/rules.test.js
// Uses only Node's built-in test runner, so there is nothing to install.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseIssueInput,
  evaluateIssue,
  buildVerdict,
  buildSignals,
  INACTIVE_MS,
} = require('../app.js');

const NOW = Date.parse('2026-12-29T12:00:00Z');
const daysAgo = (days) => new Date(NOW - days * 86400000).toISOString();

function makeIssue(overrides = {}) {
  return {
    number: 42,
    title: 'A test issue',
    state: 'open',
    state_reason: null,
    created_at: daysAgo(20),
    comments: 1,
    assignees: [],
    labels: [],
    user: { login: 'author' },
    body: 'Body text',
    ...overrides,
  };
}

function evaluate(issueOverrides = {}, options = {}) {
  const { lastCommentAt, latestComment: inlineComment, ...issueFields } = issueOverrides;
  const issue = makeIssue(issueFields);
  let latestComment;
  if ('latestComment' in options) {
    latestComment = options.latestComment;
  } else if ('latestComment' in issueOverrides) {
    latestComment = inlineComment;
  } else {
    latestComment = {
      created_at: options.lastCommentAt || lastCommentAt || daysAgo(1),
      user: { login: 'commenter' },
      body: 'Hello',
    };
  }
  const ev = evaluateIssue({
    issue,
    latestComment,
    viewer: options.viewer || '',
    now: options.now || NOW,
  });
  const verdict = buildVerdict(issue, ev, `https://github.com/owner/repo/issues/${issue.number}`);
  const signals = buildSignals(issue, ev);
  return { issue, ev, verdict, signals };
}

test('parseIssueInput accepts full links, shorthand and noisy wrappers', () => {
  const expected = {
    owner: 'processing',
    repo: 'p5.js',
    number: 9316,
    canonicalUrl: 'https://github.com/processing/p5.js/issues/9316',
  };
  assert.deepEqual(parseIssueInput('https://github.com/processing/p5.js/issues/9316'), expected);
  assert.deepEqual(parseIssueInput('  http://www.github.com/processing/p5.js/issues/9316/  '), expected);
  assert.deepEqual(parseIssueInput('github.com/processing/p5.js/issues/9316?foo=1#issue-1'), expected);
  assert.deepEqual(parseIssueInput('<https://github.com/processing/p5.js/issues/9316>'), expected);
  assert.deepEqual(parseIssueInput('processing/p5.js#9316'), expected);
  assert.equal(parseIssueInput('owner/repo.with_dots#7').repo, 'repo.with_dots');
});

test('parseIssueInput rejects empty input, PRs, lists and junk with helpful errors', () => {
  assert.match(parseIssueInput('').error, /Paste a GitHub issue link/i);
  assert.match(parseIssueInput('   ').error, /Paste a GitHub issue link/i);
  assert.match(parseIssueInput('https://github.com/owner/repo/pull/12').error, /pull request/i);
  assert.match(parseIssueInput('github.com/owner/repo/pull/12/files').error, /pull request/i);
  assert.match(parseIssueInput('https://github.com/owner/repo/issues').error, /issue list/i);
  assert.match(parseIssueInput('https://github.com/owner/repo/issues?q=is%3Aopen').error, /issue list/i);
  assert.match(parseIssueInput('https://gitlab.com/owner/repo/issues/1').error, /doesn’t look/i);
  assert.match(parseIssueInput('hello world').error, /doesn’t look/i);
  assert.match(parseIssueInput('owner/repo#0').error, /positive|doesn’t look/i);
  assert.match(parseIssueInput('https://github.com/owner/repo/issues/0').error, /positive/i);
});

test('open + unassigned + recent comment => available', () => {
  const { ev, verdict, signals, issue } = evaluate({ lastCommentAt: daysAgo(1.5) });
  assert.equal(ev.key, 'available');
  assert.equal(ev.inactive, false);
  assert.equal(verdict.title, 'Likely available');
  assert.equal(verdict.badge, 'Available');
  assert.equal(verdict.icon, 'check');
  assert.equal(verdict.advice.link, 'https://github.com/owner/repo/issues/42');
  assert.equal(signals.claim.tone, 'good');
  assert.equal(signals.claim.value, 'Unassigned');
  assert.equal(signals.activity.tone, 'good');
  assert.equal(signals.activity.value, 'Active');
  assert.equal(signals.state.tone, 'good');
  assert.ok(issue);
});

test('exactly 3 days since last comment => inactive', () => {
  const issue = makeIssue({ created_at: daysAgo(30), comments: 1 });
  const ev = evaluateIssue({
    issue,
    latestComment: { created_at: new Date(NOW - INACTIVE_MS).toISOString() },
    now: NOW,
  });
  const verdict = buildVerdict(issue, ev, 'url');
  const signals = buildSignals(issue, ev);
  assert.equal(ev.key, 'inactive');
  assert.equal(ev.inactiveDays, 3);
  assert.equal(verdict.title, 'Inactive');
  assert.equal(signals.activity.value, 'Quiet for 3 days');
  assert.equal(signals.activity.tone, 'warn');
});

test('just under 3 days since last comment => still active', () => {
  const issue = makeIssue({ created_at: daysAgo(30), comments: 1 });
  const ev = evaluateIssue({
    issue,
    latestComment: { created_at: new Date(NOW - INACTIVE_MS + 60000).toISOString() },
    now: NOW,
  });
  assert.equal(ev.key, 'available');
  assert.equal(ev.inactiveDays, 0);
});

test('fresh issue with no comments is active for its first 3 days', () => {
  const { ev, verdict, signals } = evaluate(
    { created_at: daysAgo(1), comments: 0 },
    { latestComment: null }
  );
  assert.equal(ev.key, 'available');
  assert.equal(verdict.title, 'Likely available');
  assert.match(signals.activity.detail, /No replies yet/i);
});

test('issue older than 3 days with no comments => inactive', () => {
  const { ev, verdict, signals } = evaluate(
    { created_at: daysAgo(5), comments: 0 },
    { latestComment: null }
  );
  assert.equal(ev.key, 'inactive');
  assert.equal(ev.inactiveDays, 5);
  assert.equal(verdict.title, 'Inactive');
  assert.match(verdict.summary, /5 days/);
  assert.match(signals.activity.detail, /No replies since it opened/i);
});

test('assigned to someone else => taken even if active', () => {
  const { ev, verdict, signals } = evaluate({
    assignees: [{ login: 'alice' }],
    lastCommentAt: daysAgo(1),
  });
  assert.equal(ev.key, 'taken');
  assert.equal(ev.inactive, false);
  assert.equal(verdict.title, 'Already taken');
  assert.equal(verdict.badge, 'Taken');
  assert.match(verdict.summary, /@alice is assigned/);
  assert.doesNotMatch(verdict.summary, /no new comments/);
  assert.equal(signals.claim.tone, 'bad');
  assert.equal(signals.claim.value, 'Assigned to @alice');
  assert.equal(signals.claim.detail, 'Another contributor is listed as assignee.');
  assert.equal(signals.state.tone, 'good');
});

test('taken + quiet => taken headline, inactive activity signal and badge', () => {
  const { ev, verdict, signals } = evaluate({
    assignees: [{ login: 'alice' }],
    lastCommentAt: daysAgo(8),
  });
  assert.equal(ev.key, 'taken');
  assert.equal(ev.inactive, true);
  assert.equal(ev.inactiveDays, 8);
  assert.equal(verdict.badge, 'Taken · quiet');
  assert.match(verdict.summary, /no new comments for 8 days/);
  assert.equal(verdict.advice.title, 'This one looks stuck');
  assert.equal(signals.activity.value, 'Quiet for 8 days');
  assert.equal(signals.claim.tone, 'bad');
});

test('multiple assignees are summarized', () => {
  const { verdict, signals } = evaluate({
    assignees: [{ login: 'alice' }, { login: 'bob' }, { login: 'carol' }],
    lastCommentAt: daysAgo(1),
  });
  assert.equal(verdict.title, 'Already taken');
  assert.match(verdict.summary, /^@alice, @bob and 1 other are assigned/);
  assert.equal(signals.claim.value, 'Assigned to @alice, @bob and 1 other');
  assert.match(signals.claim.detail, /Other contributors/);
});

test('viewer username changes only "assigned to me" cases', () => {
  const onlyMe = evaluate(
    { assignees: [{ login: 'OctoCat' }], lastCommentAt: daysAgo(1) },
    { viewer: '@octocat' }
  );
  assert.equal(onlyMe.ev.key, 'yours');
  assert.equal(onlyMe.verdict.title, 'Assigned to you');
  assert.equal(onlyMe.verdict.badge, 'Yours');
  assert.equal(onlyMe.verdict.icon, 'user-check');
  assert.equal(onlyMe.signals.claim.tone, 'info');
  assert.equal(onlyMe.signals.claim.value, 'Assigned to you');

  const meAndOther = evaluate(
    {
      assignees: [{ login: 'octocat' }, { login: 'alice' }],
      lastCommentAt: daysAgo(1),
    },
    { viewer: 'octocat' }
  );
  assert.equal(meAndOther.ev.key, 'taken');
  assert.match(meAndOther.verdict.summary, /@octocat and @alice are assigned/);

  const someoneElse = evaluate(
    { assignees: [{ login: 'alice' }], lastCommentAt: daysAgo(1) },
    { viewer: 'octocat' }
  );
  assert.equal(someoneElse.ev.key, 'taken');

  const unassignedWithViewer = evaluate(
    { assignees: [], lastCommentAt: daysAgo(1) },
    { viewer: 'octocat' }
  );
  assert.equal(unassignedWithViewer.ev.key, 'available');
});

test('yours + quiet => yours headline with quiet flag', () => {
  const { ev, verdict, signals } = evaluate(
    { assignees: [{ login: 'octocat' }], lastCommentAt: daysAgo(6) },
    { viewer: 'octocat' }
  );
  assert.equal(ev.key, 'yours');
  assert.equal(verdict.badge, 'Yours · quiet');
  assert.match(verdict.summary, /no new comments for 6 days/);
  assert.match(verdict.advice.title, /Check in/);
  assert.equal(signals.activity.tone, 'warn');
});

test('closed issues are always closed, with reason wording', () => {
  const completed = evaluate(
    {
      state: 'closed',
      state_reason: 'completed',
      assignees: [{ login: 'alice' }],
      lastCommentAt: daysAgo(1),
    }
  );
  assert.equal(completed.ev.key, 'closed');
  assert.equal(completed.verdict.title, 'Closed');
  assert.equal(completed.verdict.icon, 'slash');
  assert.match(completed.verdict.summary, /closed as completed/);
  assert.equal(completed.signals.state.tone, 'neutral');
  assert.equal(completed.signals.claim.tone, 'neutral');
  assert.equal(completed.signals.state.detail, 'Closed as completed.');

  const notPlanned = evaluate({ state: 'closed', state_reason: 'not_planned' });
  assert.match(notPlanned.verdict.summary, /closed as not planned/);

  const unknown = evaluate({ state: 'closed', state_reason: null });
  assert.match(unknown.verdict.summary, /This issue is closed\./);
  assert.equal(unknown.signals.state.value, 'Closed');
});

test('labels, future dates and malformed timestamps are handled safely', () => {
  const future = evaluate({ created_at: new Date(NOW + 86400000).toISOString(), comments: 0 }, { latestComment: null });
  assert.equal(future.ev.key, 'available');
  assert.equal(future.ev.inactive, false);

  const malformed = evaluate({ created_at: 'not-a-date', comments: 0 }, { latestComment: null });
  assert.equal(malformed.ev.key, 'available');
  assert.equal(malformed.ev.inactive, false);
});

test('a comment today makes an old issue active again', () => {
  const { ev, verdict } = evaluate({
    created_at: daysAgo(300),
    comments: 12,
    lastCommentAt: daysAgo(0.2),
  });
  assert.equal(ev.key, 'available');
  assert.equal(verdict.title, 'Likely available');
});

test('verdict advice never links to unsafe strings constructed from data', () => {
  for (const key of ['available', 'taken', 'inactive', 'yours', 'closed']) {
    let result;
    if (key === 'taken') result = evaluate({ assignees: [{ login: '<script>' }] });
    else if (key === 'yours') result = evaluate({ assignees: [{ login: 'me' }] }, { viewer: 'me' });
    else if (key === 'inactive') result = evaluate({ lastCommentAt: daysAgo(9) });
    else if (key === 'closed') result = evaluate({ state: 'closed' });
    else result = evaluate();
    assert.equal(result.ev.key, key);
    assert.match(result.verdict.advice.link, /^https:\/\/github\.com\//);
    assert.equal(result.verdict.advice.link.includes('<'), false);
  }
});
