# Fixtures of `test/board-update.test.ts`

| File | Content |
| --- | --- |
| `scrum-0.1.11.yml`, `kanban-0.1.11.yml`, `blank-0.1.11.yml` | The built-in templates of light-plan 0.1.11, from the tag `0.1.11`. |
| `context-feature-0.1.0.md` | The starter layout `templates/context/feature.md` of light-plan 0.1.0, from the tag `0.1.0`. |

The test reads these copies and does not call git, because a CI checkout can
be shallow. Do not edit them. A new migration gets a copy of the templates of
the version before it, beside these files.
