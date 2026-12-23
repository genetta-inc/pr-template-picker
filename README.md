# PR Template Picker

Use multiple pull request templates on GitHub and choose one from a comment, with no `?template=` URLs to remember.

GitHub lets you store several templates in `.github/PULL_REQUEST_TEMPLATE/`, but gives you no menu to pick one when you open a pull request. (Its built-in `/template` slash command only inserts a template into the box you are typing in.) This action adds one:

1. Someone opens a pull request.
2. The action comments with a checkbox for each template.
3. They tick a box, or comment `/pr-template bug`, and the template goes into the description.

Anything already written in the description is kept below the template. YAML front matter in a template (`name:`, `labels:`) is left out.

## Setup

**1. Add two or more templates** (`.md` or `.txt`) on your default branch:

```
.github/PULL_REQUEST_TEMPLATE/bug.md
.github/PULL_REQUEST_TEMPLATE/feature.md
```

`PULL_REQUEST_TEMPLATE/` at the root and `docs/PULL_REQUEST_TEMPLATE/` work too.

**2. Add this workflow** as `.github/workflows/pr-template-picker.yml`, also on your default branch:

```yaml
name: PR template picker
on:
  pull_request_target:
    types: [opened]
  issue_comment:
    types: [created, edited]

permissions:
  contents: read
  pull-requests: write

jobs:
  pick:
    if: github.event_name == 'pull_request_target' || github.event.issue.pull_request
    runs-on: ubuntu-latest
    steps:
      - uses: genetta-inc/pr-template-picker@v1
```

That is all. There is nothing to install and no account to create.

## Who can choose

| | Tick a box | Comment `/pr-template <name>` |
|---|---|---|
| Owners, members, collaborators | Yes, with write access | Yes |
| The pull request author, including from a fork | Only with write access | Yes |
| Anyone else | No | No |

GitHub only lets people with write access tick boxes in a bot's comment, so authors of fork pull requests use the command.

## What happens to the description

| Description | Result |
|---|---|
| Empty, or an untouched template | Replaced with the chosen template |
| Has your own text | Template on top, your text kept below |
| You pick the current template again | Nothing changes |
| You pick another template before editing | Only the template part changes |
| You pick another template after editing | New template on top, everything you wrote kept below |

The list is not posted when there are fewer than two templates, when a bot opened the pull request, or when the description already is one of the templates or contains all of its headings (for example, opened with `?template=bug.md`).

## Inputs

| Input | Default | |
|---|---|---|
| `github-token` | `${{ github.token }}` | Token used to read templates, comment, and edit the description. Use the default or a GitHub App token; with a personal access token, ticking a box does nothing |
| `footer` | `true` | Set to `false` to hide the one-line link under the list |

## Is `pull_request_target` safe here?

The workflow uses `pull_request_target` so that it can comment on pull requests from forks. That event is risky when a workflow checks out and runs code from the pull request. This action does neither: it reads templates from your default branch through the API and runs one dependency-free file, [`index.js`](index.js). Do not add a step that checks out pull request code to this workflow.

## License

MIT
