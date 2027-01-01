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

An unknown RPC name gets the same default: a caller without `workspace.write` gets `access_denied`,
and a caller with it learns that the plugin has no such RPC.

## Why

`daemon.manage` on plugin RPC protects nothing: a `workspace.write` holder can already run any code
through an agent. RPC reaches only the plugins that the operator installed.

There is no new permission name. Permission names live in `@getpaseo/protocol`, which the fork does
not ship, and upstream clients would not know a new name.

## Effect

Accounts without `daemon.manage`, such as the [tailnet accounts](tailnet-accounts.md) of viewer or
operator roles and their tailnet bindings, can call plugin RPCs that declare no permissions. Each
client asks once per host before it runs a plugin's client code.
