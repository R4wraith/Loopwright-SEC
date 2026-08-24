# Triggering conventions — descriptions that route

Applies to every description this repo ships or generates: `SKILL.md`'s own frontmatter, the plugin commands, and every `agents/<name>.md` produced in Steps 3–4. One axis decides the shape: **who invokes it**.

## Model-invoked (skills, generated agents)
The description is model-facing routing — it decides whether the thing fires. Rules:
- **When-to-use only.** One clause of what it is, then when to reach for it. Never a workflow summary or feature list — that belongs in the body.
- **Quote user language.** Include concrete phrases a user would actually type ("build this autonomously", "same blueprint for another idea"). Routing fires on wording, not intent.
- Generated component-owners follow the template shape `Owns <boundary>. Use for <task shapes>.` — the boundary must not overlap a sibling owner's, or dispatch becomes a coin flip.

## User-invoked (this plugin's four commands)
When a command is a deliberate human seam — or phrasing can't reliably route it — don't trust the description: set the hard control `disable-model-invocation: true` in its frontmatter. The description is then human-facing (one line for the slash-command list); strip trigger phrasing. All four `/loopwright:*` commands are this kind: the human owns the seams.

## Done-when (check every generated agent/command description)
- [ ] Says when to use it, not how it works — no step/feature summary.
- [ ] Model-invoked → quotes at least one concrete user phrase; user-invoked → `disable-model-invocation: true` set and no trigger list.
- [ ] Claims a boundary no sibling description also claims.
- [ ] One or two sentences.
