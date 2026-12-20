# Plugin permissions

Upstream, a session needs `daemon.manage` to use any plugin. With this feature, using a plugin
needs the same permissions as using Paseo. Managing plugins still needs `daemon.manage`.

| Operation                                                  | Upstream        | Fork              |
| ---------------------------------------------------------- | --------------- | ----------------- |
| Get the plugin catalog (client bundles)                    | `daemon.manage` | `daemon.read`     |
| Plugin RPC: invoke, subscribe, events                      | `daemon.manage` | `workspace.write` |
| List, install, enable, disable, remove, reload, logs, etc. | `daemon.manage` | `daemon.manage`   |

A session that loses `workspace.write` loses its plugin RPC streams.

## Why

`daemon.manage` on plugin RPC protects nothing: a `workspace.write` holder can already run any code
through an agent. RPC reaches only the plugins that the operator installed.

There is no new permission name. Permission names live in `@getpaseo/protocol`, which the fork does
not ship, and upstream clients would not know a new name.

## Effect

Clients without `daemon.manage` (such as a [limited password](password-permissions.md) or
[proxy principals](proxy-principals.md)) now load the plugins' client parts. Each client asks once
per host before it runs a plugin's client code.
