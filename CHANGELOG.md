# Changelog

## Unreleased

- Standing rules: ways of working the humans set are kept beside the plan (`rule_add`, `rule_list`, `rule_retire`, `mvplan rules`, `mvplan rule add|retire`), given to every session and subagent as requirements, passed on when a subagent starts, listed on claim, and listed by `check-pr` for the files a PR changes. Built-in rule R-0 has agents record any rule a human states, and keeps one-off feedback out.
- A session that starts in a folder holding several repos is briefed for each one that has a plan.
- A message to a person that says something is fixed, done or working is refused unless it says what was checked (a `Checked:` line) or that it wasn't. `warn` mode reminds instead; `MVPLANNER_MESSAGE_TOOLS` sets which tools count as messages. R-0 now says a rule binds whoever writes it first.
- Briefings and subagent reminders stay under Claude Code's 10,000-character hook limit: long rules are shortened, with a pointer to `rule_list` for the full text.

## 0.2.0

- The page reviews only proposals on the current level's path; the rest wait in a Later pile filterable by Must, Should and Could path. A proposal flagged with `raise_parent` is reviewed straight away.
- Each proposal on the page shows its route from the top task down, with every step's priority and need, ending in the suggested priority.
- The plan and scope skills, planner agent and `plan_edit` work top down: state each parent's need before adding its subtasks, and draw the subtasks from that need.
- Agents build only what a task's criteria name and propose anything else a person would notice before building it, at whatever priority they suggest. Completing a task with `task_update` asks what was built beyond the criteria (`beyond_criteria`).
- Proposals say which part of the parent's need they serve: `task_propose` and `mvplan propose` refuse one without a `serves` line, and the page shows it on each proposal.
- Tasks state the need they meet (`need`), like a user story, so subtasks can be judged against it. Adding under a parent with no need asks for one, on the page and in tool replies, and `plan_check` / `mvplan check` list parents without one.
- Soft nudges in the skills, planner agent and tool hints: group related subtasks under a themed parent, and challenge Musts with p3g10 (pi is 3, gravity is 10) by saying what would happen without each one. Tool replies mention when a parent passes eight subtasks.
- Rebuilt as a Claude Code plugin: MCP server, hooks, skills and agents, installable from this repo's marketplace.
- Plan format version 2: stable task ids, acceptance criteria, claims, dependencies, deferrals, proposals and a log. `mvplan migrate` converts version 1.
- The live plan is held on a `mvplanner/plan` branch, shared by every worktree, session and project; a single-file backend is available for one machine.
- `MVP(id)` and `TODO(id)` deferral markers, checked by hooks and `mvplan check`.
- `mvplan` CLI.
- Retired the VS Code extension.

## 0.0.1

- VS Code extension with an interactive plan viewer.
