# Claude ai-title

Upstream names an agent after the first line of its first prompt, cut at 60 characters. Claude Code
writes a short summary title (`ai-title`) to the session transcript, but upstream ignores it for a
live agent. With this feature, a live Claude agent takes the `ai-title` as its title.

## Configuration

`PASEO_UBLT_CLAUDE_AI_TITLE`: `1` or `true` turns it on. It is read once at daemon start. A change
needs a daemon restart.

- Unset, empty, `0` or `false`: upstream titles.
- Another value: the daemon does not start.

## Behavior

- The title changes at the end of the first turn at the latest. Claude Code writes the `ai-title`
  some seconds into the first turn, and the daemon looks for it during the turn too, at most every
  10 seconds, so a long first turn gets the title before it ends.
- A later change of the `ai-title` is adopted at the end of a turn.
- All clients see the change, as for a rename.

The daemon keeps a title that the user or the creator set:

| Title source                                    | Replaced |
| ----------------------------------------------- | -------- |
| First prompt line (upstream automatic title)    | yes      |
| An `ai-title` adopted before                    | yes      |
| Title given at creation (`title` of the create) | no       |
| Rename in the app, `update_agent`, CLI          | no       |
| `/rename` in Claude Code (`custom-title`)       | no       |

Upstream does not record whether a title is explicit. The daemon treats a title as automatic when it
is equal to the first-prompt title or to an `ai-title` of the session. A rename to exactly one of
these values is therefore treated as automatic.

## Limits

- Claude agents only. An existing agent gets the title at its next turn.
- A rename at the same moment as an adoption can be lost.

## Troubleshooting

Set `PASEO_LOG_LEVEL=debug`. Each check that keeps the title logs `Claude ai-title check
skipped` with a `reason`. An adoption logs `Adopted the Claude ai-title`.
