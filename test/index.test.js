'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, applyTemplate, newlyTicked, SEPARATOR, MARKER } = require('../index.js');

const BUG = '## Bug\n\n## Steps\n';
const FEATURE = '## Feature\n\n## Why\n';
const REPO = 'acme/app';

// In-memory GitHub: serves the endpoints the action uses and records every write.
function github({ files, body = '', author = { login: 'alice', type: 'User' }, comments = [] } = {}) {
  files = files || {
    '.github/PULL_REQUEST_TEMPLATE/bug.md': BUG,
    '.github/PULL_REQUEST_TEMPLATE/feature.md': FEATURE,
  };
  const state = { body, comments: [...comments], calls: [], unhandled: [] };
  const pr = () => ({ number: 7, body: state.body, user: author });
  const fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const p = decodeURIComponent(u.pathname);
    const data = opts.body ? JSON.parse(opts.body) : undefined;
    state.calls.push({ method, path: p, search: u.search, data });
    const reply = (status, v) => ({
      ok: status < 400, status,
      json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)),
    });
    const base = `/repos/${REPO}`;
    if (method === 'GET' && p.startsWith(`${base}/contents`)) {
      const path = p.slice(`${base}/contents`.length).replace(/^\//, '');
      if (path in files) return reply(200, files[path]);
      const prefix = path ? `${path}/` : '';
      const kids = new Map();
      for (const f of Object.keys(files)) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        const name = rest.split('/')[0];
        kids.set(name, { name, path: prefix + name, type: rest.includes('/') ? 'dir' : 'file' });
      }
      return kids.size ? reply(200, [...kids.values()]) : reply(404, { message: 'Not Found' });
    }
    if (p === `${base}/pulls/7`) {
      if (method === 'PATCH') state.body = data.body;
      return reply(200, pr());
    }
    if (p === `${base}/issues/7/comments`) {
      if (method === 'POST') {
        const c = { id: 100 + state.comments.length, body: data.body, user: { login: 'github-actions[bot]', type: 'Bot' } };
        state.comments.push(c);
        return reply(201, c);
      }
      const page = Number(u.searchParams.get('page') || 1);
      return reply(200, state.comments.slice((page - 1) * 100, page * 100));
    }
    const m = p.match(/\/issues\/comments\/(\d+)(\/reactions)?$/);
    if (m && m[2]) return reply(201, {});
    if (m && method === 'PATCH') {
      const c = state.comments.find((x) => x.id === Number(m[1]));
      c.body = data.body;
      return reply(200, c);
    }
    state.unhandled.push(`${method} ${p}`);
    return reply(500, { message: 'unhandled' });
  };
  const go = (eventName, payload, inputs = {}) =>
    run({ eventName, payload, repo: REPO, token: 't', apiUrl: 'https://api.test', footer: true, fetch, log: () => {}, ...inputs });
  return {
    state,
    open: (inputs) => go('pull_request_target', { action: 'opened', pull_request: pr() }, inputs),
    command: (text, { login = 'alice', type = 'User', association = 'NONE' } = {}) =>
      go('issue_comment', {
        action: 'created',
        issue: { number: 7, pull_request: {}, user: author },
        comment: { id: 900, body: text, user: { login, type }, author_association: association },
        sender: { login, type },
      }),
    tick: (name, { type = 'Bot' } = {}) => {
      const c = state.comments.find((x) => x.body.includes(MARKER));
      const from = c.body;
      c.body = from.split('\n').map((l) => (l.includes(`**${name}**`) ? l.replace('[ ]', '[x]') : l)).join('\n');
      return go('issue_comment', {
        action: 'edited',
        issue: { number: 7, pull_request: {}, user: author },
        comment: { id: c.id, body: c.body, user: { login: 'github-actions[bot]', type } },
        changes: { body: { from } },
        sender: { login: 'maintainer', type: 'User' },
      });
    },
  };
}
const writes = (s) => s.calls.filter((c) => c.method !== 'GET');
const picker = (s) => s.comments.filter((c) => c.body.includes(MARKER));
const ticked = (s) => picker(s)[0].body.split('\n').filter((l) => l.startsWith('- [x]'));

test('posts one list when a PR is opened, and only one on a re-run', async () => {
  const g = github();
  await g.open();
  await g.open();
  assert.equal(picker(g.state).length, 1);
  assert.match(picker(g.state)[0].body, /- \[ \] \*\*bug\*\*/);
  assert.match(picker(g.state)[0].body, /- \[ \] \*\*feature\*\*/);
  assert.equal(g.state.body, '');
});

test('finds an existing list beyond the first page of comments', async () => {
  const g = github();
  await g.open();
  const list = g.state.comments.pop();
  for (let i = 0; i < 130; i++) g.state.comments.push({ id: 1000 + i, body: 'hi', user: { login: 'bob', type: 'User' } });
  g.state.comments.push(list);
  await g.open();
  assert.equal(picker(g.state).length, 1);
});

test('stays silent with fewer than two templates, for bot PRs, and when a template is already filled in', async () => {
  const one = github({ files: { '.github/PULL_REQUEST_TEMPLATE/bug.md': BUG } });
  const none = github({ files: { 'README.md': 'x' } });
  const bot = github({ author: { login: 'dependabot[bot]', type: 'Bot' } });
  const filled = github({ body: '## Bug\nIt crashes\n\n## Steps\n1. open' });
  for (const g of [one, none, bot, filled]) {
    await g.open();
    assert.deepEqual(writes(g.state), []);
    assert.deepEqual(g.state.unhandled, []);
  }
});

test('still offers the list when the body is the untouched single default template', async () => {
  const g = github({
    files: {
      '.github/pull_request_template.md': BUG,
      '.github/PULL_REQUEST_TEMPLATE/bug.md': '## Bug\n',
      '.github/PULL_REQUEST_TEMPLATE/feature.md': FEATURE,
    },
    body: BUG.replace(/\n/g, '\r\n'),
  });
  await g.open();
  assert.equal(picker(g.state).length, 1);
  await g.tick('feature');
  assert.equal(g.state.body, FEATURE);
});

test('reads templates from root, docs and .github, ignoring other file types', async () => {
  const g = github({
    files: {
      'PULL_REQUEST_TEMPLATE/a.md': '# A',
      'docs/pull_request_template/b.txt': 'B text',
      '.github/PULL_REQUEST_TEMPLATE/c.md': '# C',
      '.github/PULL_REQUEST_TEMPLATE/config.yml': 'x: 1',
    },
  });
  await g.open();
  const body = picker(g.state)[0].body;
  for (const n of ['a', 'b', 'c']) assert.ok(body.includes(`**${n}**`), n);
  assert.ok(!body.includes('config'));
});

test('never asks for a ref, so templates come from the default branch', async () => {
  const g = github();
  await g.open();
  const reads = g.state.calls.filter((c) => c.path.includes('/contents'));
  assert.ok(reads.length > 0);
  assert.ok(reads.every((c) => !c.search.includes('ref=')));
});

test('ticking a box fills the body and leaves exactly one tick', async () => {
  const g = github();
  await g.open();
  await g.tick('bug');
  assert.equal(g.state.body, BUG);
  await g.tick('feature');
  assert.equal(g.state.body, FEATURE);
  assert.equal(ticked(g.state).length, 1);
  assert.match(ticked(g.state)[0], /\*\*feature\*\*/);
});

test('keeps what the author wrote, below the template', async () => {
  const g = github({ body: 'My notes\n\n- one' });
  await g.open();
  await g.tick('bug');
  assert.ok(g.state.body.startsWith(BUG.trimEnd()));
  assert.ok(g.state.body.endsWith('My notes\n\n- one'));
  await g.tick('feature');
  assert.ok(g.state.body.startsWith(FEATURE.trimEnd()));
  assert.ok(!g.state.body.includes('## Bug'));
  assert.ok(g.state.body.endsWith('My notes\n\n- one'));
});

test('switching after editing the template keeps the edits', async () => {
  const g = github({ body: 'My notes' });
  await g.open();
  await g.tick('bug');
  g.state.body = g.state.body.replace('## Steps', '## Steps\n1. click');
  await g.tick('feature');
  assert.ok(g.state.body.startsWith(FEATURE.trimEnd()));
  assert.ok(g.state.body.includes('1. click'));
  assert.ok(g.state.body.includes('My notes'));
  assert.equal(g.state.body.split(SEPARATOR).length, 2);
});

test('choosing the current template again changes nothing', async () => {
  const g = github();
  await g.open();
  await g.tick('bug');
  g.state.body = '## Bug\nfilled\n\n## Steps\n1. click';
  const before = g.state.body;
  await g.command('/pr-template bug');
  assert.equal(g.state.body, before);
});

test('/pr-template works for the PR author and for maintainers', async () => {
  for (const who of [{ login: 'alice' }, { login: 'm', association: 'MEMBER' }, { login: 'o', association: 'OWNER' }, { login: 'c', association: 'COLLABORATOR' }]) {
    const g = github();
    await g.open();
    await g.command('/pr-template Bug.md', who);
    assert.equal(g.state.body, BUG, who.login);
    assert.match(ticked(g.state)[0], /\*\*bug\*\*/);
  }
});

test('/pr-template from anyone else, or with an unknown name, leaves the body alone', async () => {
  const g = github({ body: 'mine' });
  await g.command('/pr-template bug', { login: 'mallory', association: 'CONTRIBUTOR' });
  await g.command('/pr-template bug', { login: 'x[bot]', type: 'Bot', association: 'MEMBER' });
  await g.command('/pr-template nope');
  await g.command('please use /pr-template bug');
  assert.equal(g.state.body, 'mine');
  assert.ok(!g.state.calls.some((c) => c.method === 'PATCH'));
});

test('ignores a look-alike list written by a person, and comments on plain issues', async () => {
  const g = github();
  await g.open();
  await g.tick('bug', { type: 'User' });
  assert.equal(g.state.body, '');
  const before = g.state.calls.length;
  await run({
    eventName: 'issue_comment', repo: REPO, token: 't', apiUrl: 'https://api.test', footer: true, log: () => {},
    fetch: async () => { throw new Error('must not call the API'); },
    payload: { action: 'created', issue: { number: 1, user: { login: 'alice' } }, comment: { body: '/pr-template bug', user: { login: 'alice', type: 'User' } } },
  });
  assert.equal(g.state.calls.length, before);
});

test('the footer can be turned off', async () => {
  const on = github();
  const off = github();
  await on.open();
  await off.open({ footer: false });
  assert.match(picker(on.state)[0].body, /github\.com\/genetta-inc\/pr-template-picker/);
  assert.doesNotMatch(picker(off.state)[0].body, /github\.com\/genetta-inc\/pr-template-picker/);
});

test('an API error is reported, not swallowed', async () => {
  const fetch = async () => ({ ok: false, status: 403, text: async () => 'Resource not accessible' });
  await assert.rejects(
    run({ eventName: 'pull_request_target', repo: REPO, token: 't', apiUrl: 'https://api.test', footer: true, log: () => {}, fetch,
      payload: { action: 'opened', pull_request: { number: 7, body: '', user: { login: 'a', type: 'User' } } } }),
    /403/);
});

test('newlyTicked reports only the box that changed', () => {
  const a = '- [ ] **x** <!-- t:x.md -->\n- [x] **y** <!-- t:y.md -->';
  const b = '- [X] **x** <!-- t:x.md -->\r\n- [x] **y** <!-- t:y.md -->';
  assert.equal(newlyTicked(a, b), 'x.md');
  assert.equal(newlyTicked(b, a), null);
});

test('applyTemplate treats a body with only whitespace as empty', () => {
  assert.equal(applyTemplate(' \r\n', BUG, [BUG, FEATURE]), BUG);
});

test('leaves YAML front matter out of the description, even when the template has nothing else', async () => {
  const front = "---\nname: Bug\nlabels: 'bug'\n---\n";
  const g = github({
    files: {
      '.github/PULL_REQUEST_TEMPLATE/blank.md': '---\nname: Blank\n---\n',
      '.github/PULL_REQUEST_TEMPLATE/bug.md': front + BUG,
      '.github/PULL_REQUEST_TEMPLATE/rule.md': '---\n\nText between rules\n\n---\nEnd\n',
    },
    body: 'My notes',
  });
  await g.open();
  await g.tick('bug');
  assert.ok(g.state.body.startsWith('## Bug'));
  await g.tick('blank');
  assert.equal(g.state.body, 'My notes');
  await g.tick('rule');
  assert.ok(g.state.body.startsWith('---\n\nText between rules'));
  // Opened with ?template=bug.md: GitHub puts the raw file, front matter included, in the description.
  g.state.body = front + BUG;
  await g.tick('blank');
  assert.equal(g.state.body, '');
});

const PLAIN = {
  '.github/PULL_REQUEST_TEMPLATE/a.md': '- [ ] tests\n',
  '.github/PULL_REQUEST_TEMPLATE/b.md': FEATURE,
};

test('choosing the current template again changes nothing, with no headings or a removed heading', async () => {
  for (const [files, name, edited] of [[PLAIN, 'a', '- [x] tests\nDone'], [undefined, 'bug', '## Bug\nIt crashes']]) {
    const g = github({ files });
    await g.open();
    await g.tick(name);
    g.state.body = edited;
    await g.command(`/pr-template ${name}`);
    assert.equal(g.state.body, edited);
    g.state.body = '';
    await g.command(`/pr-template ${name}`);
    assert.notEqual(g.state.body, '');
  }
});

test('choosing the template a PR was opened with changes nothing', async () => {
  const body = '## Bug\nIt crashes\n\n## Steps\n1. open';
  const g = github({ body });
  await g.open();
  await g.command('/pr-template bug');
  assert.equal(g.state.body, body);
  await g.command('/pr-template feature');
  assert.ok(g.state.body.startsWith(FEATURE.trimEnd()));
  assert.ok(g.state.body.endsWith(body));
});

test('stays silent when the description is a template without headings', async () => {
  const g = github({ files: PLAIN, body: '- [ ] tests' });
  await g.open();
  assert.deepEqual(writes(g.state), []);
});

test('reads the command from the first line, and leaves the built-in /template alone', async () => {
  const g = github();
  await g.command('/template bug');
  assert.equal(g.state.body, '');
  await g.command('/pr-template bug\r\nthanks');
  assert.equal(g.state.body, BUG);
});
