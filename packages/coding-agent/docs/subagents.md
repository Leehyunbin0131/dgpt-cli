# Subagents

Pi can hand work to subagents: separate sessions with their own context, tools, and system prompt. The parent session receives only their results. The feature is a built-in copy of the [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) extension.

## Run subagents

Ask for them in your prompt. Pi does not start them on its own:

```text
Use two subagents in parallel: one reviews src/auth for bugs, the other lists missing tests.
```

Every agent sends its own model requests, so several agents use your quota faster than one session.

| Agent type | Purpose |
|---|---|
| `general-purpose` | Multi-step tasks with all tools |
| `Explore` | Read-only code search |
| `Plan` | Read-only planning |

Agents use the model of the current session unless you name another one or the agent file sets `model`. They run in the background by default and report when they finish.

- `/agents` lists running agents, agent types, scheduled jobs, workflows, and settings.
- `@explore find the config loader` at the prompt sends a message to an agent, or starts one of that type.
- `ctrl+b` moves a waiting foreground agent to the background.

For a fixed sequence of agents, ask for a workflow. The model writes a JavaScript script that starts agents with `agent()`, `parallel()`, and `pipeline()`, and runs it with the `SubagentWorkflow` tool.

## Define an agent

Create a Markdown file in one of these directories. Its frontmatter configures the agent, and its body is the system prompt:

- `~/.pi/agent/agents/` for all projects
- `.pi/agents/` or `.agents/agents/` for one project

```markdown
---
name: reviewer
description: Reviews a diff for bugs. Use it when the user asks for a review.
tools: read, grep, find, bash
model: haiku
---
Review the changes the user names. Report each bug with its file and line. Do not edit files.
```

Workflow scripts live in `workflows/` next to `agents/` in the same places, as `<name>.js`.

Pi reads a project's agents, workflows, and subagent settings only after [project trust](security.md#understand-project-trust) is granted.

## Settings

Change settings under `/agents` → Settings, or in `~/.pi/agent/subagents.json`. A trusted project can override them in `.pi/subagents.json`.

| Setting | Default | Description |
|---|---|---|
| `maxConcurrent` | `3` | Background agents that run at once, and agents one workflow runs at once. More wait in a queue. |
| `maxConcurrentForeground` | `3` | Agents the session waits for that run at once. `0` removes the limit. |
| `maxSubagentDepth` | `1` | Depth of delegation. With `2`, subagents can start their own subagents. |
| `workflowsEnabled` | `true` | Offer the `SubagentWorkflow` tool. |
| `workflowToolExposure` | `"skill"` | `"inline"` puts the full script reference into every request instead of a file the model reads when needed. |
| `toolDescriptionMode` | `"full"` | `"compact"` shortens the `Agent` tool description to save tokens. |

The [upstream documentation](https://github.com/tintinweb/pi-subagents#readme) describes all settings and agent options. Its defaults for the settings above differ.

## Disable or replace

Disable `subagents` under Built-in in `pi config`, or set `"extensions": ["-builtin:subagents"]` in [settings](settings.md#resources). An installed extension that registers an `Agent` tool or `/agents`, such as the original `@tintinweb/pi-subagents` package, replaces the built-in one.
