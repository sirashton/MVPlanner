<!-- mvplanner -->
## Planning: MVPlanner

This repository is planned in MVPlanner. The live plan is on the `mvplanner/plan` branch, and other agents, in other sessions and projects, are working from it at the same time.

Every session should start with an "MVPlanner:" briefing that gives you an agent id and the next tasks. If yours didn't, the MVPlanner plugin isn't loaded:

1. Don't edit code yet. Without the plugin you can't see what other agents have claimed.
2. Tell the human, and suggest `/plugin install mvplanner@mvplanner` (or, for cloud sessions, adding `claude plugin marketplace add sirashton/MVPlanner && claude plugin install mvplanner@mvplanner` to the environment's setup script).
3. Never read, edit or commit a `plan.json` in the checkout.

Standing rules: the briefing also lists the standing rules the humans set for this repo (`mvplan rules` shows them). They are requirements, not background: follow them, put the ones that apply in every subagent's prompt, and when a human states a new way of working, record it with `rule_add` (or `mvplan rule add`) instead of only in your notes.
