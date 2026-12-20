# Plugin permissions

Upstream, a plugin RPC or subscription that declares no permissions needs `daemon.manage`. With
this feature, it needs `workspace.write`. Managing plugins still needs `daemon.manage`.

| Operation                                            | Upstream                       | Fork                             |
| ---------------------------------------------------- | ------------------------------ | -------------------------------- |
| Get the plugin catalog (client bundles)              | `daemon.read`                  | `daemon.read`                    |
| Plugin RPC: invoke, subscribe, events                | declared; else `daemon.manage` | declared; else `workspace.write` |
| List the plugins                                     | `daemon.read`                  | `daemon.read`                    |
| Install, enable, disable, remove, reload, logs, etc. | `daemon.manage`                | `daemon.manage`                  |

A session that loses the permission of a plugin stream loses the stream.

## Why

`daemon.manage` on plugin RPC protects nothing: a `workspace.write` holder can already run any code
through an agent. RPC reaches only the plugins that the operator installed.

There is no new permission name. Permission names live in `@getpaseo/protocol`, which the fork does
not ship, and upstream clients would not know a new name.

## Effect

Clients without `daemon.manage` (such as a [limited password](password-permissions.md) or
[proxy principals](proxy-principals.md)) can call plugin RPCs that declare no permissions. Each
client asks once per host before it runs a plugin's client code.
