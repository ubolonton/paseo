# Password permissions

Upstream, the daemon password gives every permission. With this feature, the password gives only
the permissions that you list. Use it when clients share a password but must not manage the daemon.

## Configuration

`PASEO_UBLT_PASSWORD_PERMISSIONS`: a comma-separated list of
[daemon permissions](../../docs/permissions.md#permissions), such as
`daemon.read,workspace.read,workspace.write`. It is read once at daemon start. A change needs a
daemon restart.

- Unset or empty: the password gives every permission, as upstream.
- An unknown permission: the daemon does not start.

## Scope

| Admission                                                                  | Limited                           |
| -------------------------------------------------------------------------- | --------------------------------- |
| Password in the hello                                                      | yes                               |
| Password as a bearer token (`Authorization` header or WebSocket protocol)  | yes                               |
| Device key of the Owner account (an older app saves one at password login) | yes                               |
| Device key of another account (invites)                                    | no, the account sets them         |
| Local credential (the local CLI, Paseo Desktop on the same host)           | no                                |
| [Proxy principals](proxy-principals.md)                                    | no, the principals file sets them |

A client can still ask for fewer permissions in its hello (`sessionPermissions`).

The limit is also the session's permission ceiling. Plugin RPCs, caller-scoped plugin sessions,
`access.admit.before` hooks, and push registrations get the limited permissions, not those of the
Owner account.

## Operations

At start, the daemon logs `Daemon password permissions limited` with the list.
