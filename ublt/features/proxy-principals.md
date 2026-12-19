# Proxy principals

A reverse proxy on the tailnet authenticates the user and passes the user's login to the daemon in a
request header. The daemon admits the connection with permissions per login, with no daemon
password. Typical proxy: an HTTP proxy that sets the header from Tailscale identity.

## Trust model

The daemon uses the header only when the TCP peer of the WebSocket is a tailnet node with the proxy
tag. It asks the host's `tailscaled` (LocalAPI whois) for the tags of the peer address. So the
tailnet policy, which decides who can own the tag, is the trust root. There is no proxy address or
shared secret to configure.

The daemon never trusts the header on:

- loopback connections,
- relay and hub connections,
- any connection when `tailscaled` does not answer.

## Configuration

Environment variables, read once at daemon start. A change needs a daemon restart.

| Variable                       | Value                                                     |
| ------------------------------ | --------------------------------------------------------- |
| `PASEO_UBLT_PRINCIPAL_HEADER`  | Header name, case-insensitive. Unset: the feature is off. |
| `PASEO_UBLT_PROXY_TAG`         | The proxy's tailnet tag, such as `tag:paseo-proxy`.       |
| `PASEO_UBLT_PRINCIPALS_FILE`   | Path of the principals file.                              |
| `PASEO_UBLT_TAILSCALED_SOCKET` | Optional. Default `/var/run/tailscale/tailscaled.sock`.   |

If the header variable is set and the tag (with the `tag:` prefix) or the file is missing, the
feature stays off and the daemon logs an error.

### Principals file

A JSON object. Each key is a login, as the proxy sends it. Each value is a list of
[daemon permissions](../../docs/permissions.md#permissions). The key `*` applies to every login
without its own key.

```json
{
  "alice@example.com": ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"],
  "*": ["daemon.read"]
}
```

The daemon does not start if the file is not valid JSON, is not an object, or names an unknown
permission.

## Admission

For a connection from a trusted proxy that carries the header:

| Login in the file (or `*` present) | Client sends a credential | Result                                                                               |
| ---------------------------------- | ------------------------- | ------------------------------------------------------------------------------------ |
| yes                                | either                    | Admitted as `proxy:<login>` with the login's permissions. The credential is ignored. |
| no                                 | yes                       | The normal check of the credential.                                                  |
| no                                 | no                        | Rejected: `password_required`, "Login <login> has no permissions on this daemon".    |

A credential is a password (in the hello or as a bearer), a device key, an invite or a plugin
credential. A connection without the header, or from an untrusted peer, gets the normal check. A
client can still ask for fewer permissions in its hello (`sessionPermissions`).

## Requirements on the proxy

- Overwrite the header on every request. Never pass a client's copy through. Node.js joins repeated
  headers with `, `, so an appended header gives a login like `mallory, alice@example.com`. That
  login has no key of its own, so it gets the `*` permissions if `*` is present.
- Be an HTTP proxy, not a TCP one, so it can set the header.
- Connect to the daemon directly over the tailnet, from the node that has the tag. A hop in between
  changes the TCP peer.

## Requirements on the daemon host

- The daemon user can reach the `tailscaled` socket.
- The daemon listens on an address that the proxy reaches over the tailnet.

## Operations

- A tag change on the proxy node takes effect within 30 seconds (whois cache per peer address). A
  failed whois is not cached.
- Log lines:
  - At start: `Proxy principal header enabled`, with the header, the tag and the logins.
  - Per connection: `Admitted proxy principal`, `Rejected hello from unknown proxy principal`,
    `Ignored proxy principal header from an untrusted peer`, and
    `Tailscale whois failed; proxy principal header not trusted`.
- The sessions use upstream's `plugin` auth method, as a login from a sign-in plugin. The app
  lists them as plugin sessions. A daemon password change keeps them.
