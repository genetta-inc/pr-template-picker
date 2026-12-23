'use strict';
// PR Template Picker. No dependencies, and it never checks out or runs pull request code.
const fs = require('node:fs');

const MARKER = '<!-- pr-template-picker -->';
const SEPARATOR = '<!-- pr-template-picker: original description below -->';
const HOME = 'https://github.com/genetta-inc/pr-template-picker';
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];

const norm = (s) => (s || '').replace(/\r\n?/g, '\n').trim();
const isTemplateFile = (e) => e.type === 'file' && /\.(md|txt)$/i.test(e.name);
const stem = (name) => name.replace(/\.[^.]+$/, '');
// GitHub does not strip front matter from pull request templates, so do it here.
function stripFrontMatter(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trimEnd() !== '---' || !/^[\w-]+:/.test(lines[1] || '')) return text;
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  return end < 0 ? text : lines.slice(end + 1).join('\n').replace(/^\n+/, '');
}
const headings = (s) => norm(s).split('\n').filter((l) => /^#{1,6}\s+\S/.test(l)).map((l) => l.trim());

function hasAllHeadings(body, template) {
  const want = headings(template);
  const have = new Set(headings(body));
  return want.length > 0 && want.every((h) => have.has(h));
}

// True when the description is one of these templates, filled in or not.
function usesTemplate(body, templates) {
  return norm(body) !== '' && templates.some((t) =>
    hasAllHeadings(body, t.text) || [t.text, t.raw].some((s) => norm(s) === norm(body)));
}

// Returns the new description. Text a person wrote is always kept, below SEPARATOR.
function applyTemplate(body, template, known) {
  const untouched = (s) => norm(s) === '' || known.some((k) => norm(k) === norm(s));
  const text = (body || '').replace(/\r\n?/g, '\n');
  const at = text.indexOf(SEPARATOR);
  const top = at < 0 ? text : text.slice(0, at);
  const kept = at < 0 ? '' : text.slice(at + SEPARATOR.length).trim();
  const original = [untouched(top) ? '' : top.trim(), kept].filter(Boolean).join('\n\n');
  if (!norm(template)) return original;
  return original ? `${template.trimEnd()}\n\n${SEPARATOR}\n\n${original}` : template;
}

function renderList(templates, selected, footer) {
  const lines = templates.map((t) =>
    `- [${t.name === selected ? 'x' : ' '}] **${t.label}** <!-- t:${encodeURIComponent(t.name)} -->`);
  const out = [
    MARKER,
    '### Choose a pull request template',
    '',
    ...lines,
    '',
    'Tick a box, or comment `/pr-template <name>`. Anything already written in the description is kept.',
  ];
  if (footer) out.push('', `<sub>Added by [PR Template Picker](${HOME})</sub>`);
  return out.join('\n');
}

function tickedNames(body) {
  const names = [];
  for (const line of (body || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[-*] \[[xX]\] .*<!-- t:(\S+) -->\s*$/);
    if (m) names.push(decodeURIComponent(m[1]));
  }
  return names;
}

function newlyTicked(before, after) {
  const old = new Set(tickedNames(before));
  return tickedNames(after).find((n) => !old.has(n)) || null;
}

function findTemplate(templates, query) {
  const q = query.trim().toLowerCase();
  return templates.find((t) => t.name.toLowerCase() === q) || templates.find((t) => t.label.toLowerCase() === q);
}

function client({ repo, token, apiUrl, fetch }) {
  const call = async (method, path, { data, raw, allow404 } = {}) => {
    const res = await fetch(`${apiUrl}/repos/${repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'pr-template-picker',
        ...(data ? { 'content-type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub API ${method} ${path} failed: ${res.status} ${await res.text()}`);
    return raw ? res.text() : res.json();
  };
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
  return {
    // No ref is passed, so these always read the default branch.
    list: async (path) => (await call('GET', `/contents${path ? `/${enc(path)}` : ''}`, { allow404: true })) || [],
    read: (path) => call('GET', `/contents/${enc(path)}`, { raw: true }),
    pull: (n) => call('GET', `/pulls/${n}`),
    setBody: (n, body) => call('PATCH', `/pulls/${n}`, { data: { body } }),
    comment: (n, body) => call('POST', `/issues/${n}/comments`, { data: { body } }),
    editComment: (id, body) => call('PATCH', `/issues/comments/${id}`, { data: { body } }),
    react: (id, content) => call('POST', `/issues/comments/${id}/reactions`, { data: { content } }),
    findList: async (n) => {
      for (let page = 1; ; page++) {
        const batch = await call('GET', `/issues/${n}/comments?per_page=100&page=${page}`);
        const hit = batch.find(isListComment);
        if (hit || batch.length < 100) return hit || null;
      }
    },
  };
}

const isListComment = (c) => c.user && c.user.type === 'Bot' && (c.body || '').startsWith(MARKER);

async function loadTemplates(api) {
  const choices = [];
  const defaults = [];
  for (const parent of ['.github', '', 'docs']) {
    const entries = await api.list(parent);
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      if (e.type === 'dir' && e.name.toLowerCase() === 'pull_request_template') {
        for (const f of (await api.list(e.path)).filter(isTemplateFile)) {
          if (!choices.some((c) => c.name === f.name)) choices.push({ name: f.name, path: f.path });
        }
      } else if (isTemplateFile(e) && stem(e.name).toLowerCase() === 'pull_request_template') {
        defaults.push(e.path);
      }
    }
  }
  choices.sort((a, b) => a.name.localeCompare(b.name));
  for (const c of choices) {
    const clash = choices.some((o) => o !== c && stem(o.name).toLowerCase() === stem(c.name).toLowerCase());
    c.label = clash ? c.name : stem(c.name);
  }
  await Promise.all(choices.map(async (c) => {
    c.raw = await api.read(c.path);
    c.text = stripFrontMatter(c.raw);
  }));
  return { choices, defaults: await Promise.all(defaults.map(api.read)) };
}

async function choose(api, number, template, { choices, defaults }, footer) {
  const list = await api.findList(number);
  const pull = await api.pull(number);
  const current = list && (list.body.match(/<!-- selected:(\S+) -->/) || [])[1];
  // Without a list (opened with ?template=), the description itself tells which template is in use.
  const again = norm(pull.body) !== '' &&
    (list ? current === encodeURIComponent(template.name) : usesTemplate(pull.body, [template]));
  if (!again) {
    const next = applyTemplate(pull.body, template.text, [...choices.flatMap((c) => [c.text, c.raw]), ...defaults]);
    if (next !== pull.body) await api.setBody(number, next);
  }
  if (list) {
    const body = `${renderList(choices, template.name, footer)}\n<!-- selected:${encodeURIComponent(template.name)} -->`;
    if (body !== list.body) await api.editComment(list.id, body);
  }
}

async function run({ eventName, payload, repo, token, apiUrl, footer, fetch, log }) {
  const api = client({ repo, token, apiUrl, fetch });

  if (eventName === 'pull_request_target' || eventName === 'pull_request') {
    const pr = payload.pull_request;
    if (payload.action !== 'opened') return log('Nothing to do for this event.');
    if (pr.user.type === 'Bot') return log('Opened by a bot, skipping.');
    const templates = await loadTemplates(api);
    if (templates.choices.length < 2) return log('Fewer than two templates found, skipping.');
    const isDefault = templates.defaults.some((d) => norm(d) === norm(pr.body));
    if (!isDefault && usesTemplate(pr.body, templates.choices)) {
      return log('The description already uses a template, skipping.');
    }
    if (await api.findList(pr.number)) return log('The list is already there.');
    await api.comment(pr.number, renderList(templates.choices, null, footer));
    return log('Posted the list.');
  }

  if (eventName !== 'issue_comment' || !payload.issue.pull_request) return log('Not a pull request event.');
  const { comment, issue } = payload;

  if (payload.action === 'edited') {
    // GitHub only lets people with write access edit the bot's comment, so a tick needs no further check.
    if (!isListComment(comment) || (payload.sender && payload.sender.type === 'Bot')) return log('Not the list.');
    const name = newlyTicked(payload.changes && payload.changes.body && payload.changes.body.from, comment.body);
    if (!name) return log('No new tick.');
    const templates = await loadTemplates(api);
    const template = templates.choices.find((t) => t.name === name);
    if (!template) return log('That template no longer exists.');
    return choose(api, issue.number, template, templates, footer);
  }

  if (payload.action === 'created') {
    // Not `/template`: GitHub has a built-in slash command with that name.
    const m = (comment.body || '').match(/^\/pr-template[ \t]+([^\r\n]+?)[ \t]*(?:\r?\n|$)/);
    if (!m || comment.user.type === 'Bot') return log('No command.');
    const allowed = comment.user.login === issue.user.login || TRUSTED.includes(comment.author_association);
    if (!allowed) return log('Only the author or a collaborator can choose a template.');
    const templates = await loadTemplates(api);
    const template = findTemplate(templates.choices, m[1]);
    if (!template) log('No template with that name.');
    else await choose(api, issue.number, template, templates, footer);
    await api.react(comment.id, template ? '+1' : 'confused').catch((e) => log(`Could not react: ${e.message}`));
  }
}

module.exports = { run, applyTemplate, newlyTicked, MARKER, SEPARATOR };

if (require.main === module) {
  const env = process.env;
  run({
    eventName: env.GITHUB_EVENT_NAME,
    payload: JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    repo: env.GITHUB_REPOSITORY,
    token: env['INPUT_GITHUB-TOKEN'],
    apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
    footer: (env.INPUT_FOOTER || 'true').trim().toLowerCase() !== 'false',
    fetch: globalThis.fetch,
    log: (m) => console.log(m),
  }).catch((e) => {
    console.log(`::error::${String(e.message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
    process.exitCode = 1;
  });
}
