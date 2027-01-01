# Tailnet accounts

The daemon keeps one account per principal, as a file lists them (ADR 0025 in the home-lab repo,
`docs/adrs/0025-paseo-accounts-per-principal.md`). A principal is a person (`user:<name>`) or a Tailscale tag (`tag:<tag>`). There are two ways in to
an account:

- A device key, paired with an upstream invite. This does not change.
- A tailnet binding: a reverse proxy on the tailnet sends the login of an untagged node, or the tags
  of a tagged node, and the binding maps it to a principal.

No password is necessary. Run the daemon in protected mode (`paseo access enable`).

A daemon's connected-host links reach other daemons through the proxy, so they sign in with the
tailnet identity of their node, as its other clients do: the owner's login, or the node's tags. A
tagged agent host with links needs a binding for one of its tags.

## Configuration

Environment variables, read once at daemon start. A change needs a daemon restart.

| Variable                       | Value                                                           |
| ------------------------------ | --------------------------------------------------------------- |
| `PASEO_UBLT_PRINCIPALS_FILE`   | Path of the principals file. Unset: the feature is off.         |
| `PASEO_UBLT_PRINCIPAL_HEADER`  | Login header, case-insensitive, such as `Tailscale-User-Login`. |
| `PASEO_UBLT_TAGS_HEADER`       | Tags header, case-insensitive, such as `Tailscale-Node-Tags`.   |
| `PASEO_UBLT_PROXY_TAG`         | The proxy's tailnet tag, such as `tag:paseo-proxy`.             |
| `PASEO_UBLT_TAILSCALED_SOCKET` | Optional. Default `/var/run/tailscale/tailscaled.sock`.         |

The file alone provisions the accounts. The bindings also need a header variable and the proxy tag.
If a header variable is set and the tag (with the `tag:` prefix) is missing, the bindings stay off
and the daemon logs an error.

### Principals file

```json
{
  "principals": {
    "user:alice": {
      "permissions": ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"],
      "avatar": "/etc/paseo/avatars/alice.png"
    },
    "tag:ci": ["daemon.read", "workspace.read"]
  },
  "bindings": [
    { "login": "alice@example.com", "principal": "user:alice" },
    { "login": "alice.viewer@example.com", "principal": "user:alice", "ceiling": ["daemon.read"] },
    { "tag": "tag:ci", "principal": "tag:ci" }
  ]
}
```

- `principals`: principal id → a non-empty list of
  [daemon permissions](../../docs/permissions.md#permissions), or an object with `permissions` (that
  list) and an optional `avatar` (the absolute path of an image on the daemon host). The operator
  resolves roles to these lists. The daemon knows no roles.
- `bindings` (optional): each has exactly one of `login` or `tag` (with the `tag:` prefix), a
  `principal` from `principals`, and an optional `ceiling`, a permission list that limits the
  session.

The daemon does not start if the file is not valid JSON, has an unknown key, has a principal id
other than `user:` or `tag:`, has two principals with one label (`user:ci` and `tag:ci`), names an
unknown permission or principal, binds one login or tag twice, or has an avatar that is not a
readable, valid image.

## Accounts

At each start, the daemon upserts one account per principal with upstream's external key
(`ublt`, principal id), the permissions of the file, and the metadata `ublt.principal` = principal
id. The label is the principal id without its kind: `user:alice` → `alice`, `tag:ci` → `ci`. It is
only for display: the daemon finds its accounts by the external key and the metadata. `user:`
accounts are people; `tag:` accounts are service accounts. The file wins: a label or permission
change in the app lasts until the next start.

### Avatars

The upsert does not change an account's avatar. For a principal with `avatar`, the daemon reads the
image at start and checks it as upstream checks an app upload (PNG, JPEG, GIF, WebP or ICO, square,
at most 1024 px and 512 KB). After the upsert, it compares the image's upstream revision with the
account's stored avatar, and sets the image through upstream (as an app upload, which tells the
connected clients) only when they differ. A principal without `avatar` keeps the account's avatar,
such as one set in the app.

The daemon revokes an active account with `ublt.principal` metadata whose principal the file no
longer lists (upstream `revokeAccount`: it has no delete). This also revokes the account's device
keys and pending invites, and disconnects its sessions. If the principal comes back, the daemon
reactivates the same account, but each device must pair again. An account without the metadata is
not the file's.

## Admission

The binding step runs only for a connection from a trusted proxy that carries a header. It runs
after upstream's admission: invites, sign-in plugins, saved sign-ins (device keys) and a daemon
password decide first. When upstream finds no sign-in (`auth_required` or `password_required`), or
would admit the connection as the Owner because access control is off, the binding decides:

| Headers                                   | Result                                        |
| ----------------------------------------- | --------------------------------------------- |
| A login with a binding                    | Admitted to the binding's account             |
| Tags, of which exactly one has a binding  | Admitted to the binding's account             |
| An unknown login, or tags with no binding | Refused, `auth_required`                      |
| Tags of which more than one has a binding | Refused, `auth_required`                      |
| A login and tags                          | Refused, `auth_required`: see the proxy rules |
| The binding's account is revoked          | Refused, `account_revoked`                    |

An admitted session:

- Has the account's permissions ∩ the binding's ceiling. The ceiling is the session's permission
  ceiling, so later re-derivations (account updates, admission hooks, plugin callers, push logins)
  keep it. A client can still ask for fewer permissions (`sessionPermissions`).
- Uses upstream's `plugin` auth method, the method for a login that an outside authenticator
  vouches for. The app lists it as a plugin session. A daemon password change keeps it.
- Has the session metadata `ublt.tailnetBinding` = `{ kind, value, principal }`, which plugins and
  the `access.*` audit hooks see in the call origin.
- Never pairs a device key. The admission carries no proven device, even if the hello proved one,
  so upstream cannot enroll it later (it enrolls the proven key of a session that turns on access
  control or removes the password). Only an invite pairs a key. The client may still save its key
  locally, as for any admission.

A connection without a header, or from an untrusted peer, gets upstream's check only.
HTTP requests do not use bindings: in protected mode, a remote HTTP request without a password gets
401, as upstream.

## Trust model

The daemon uses the headers only when the TCP peer of the WebSocket is a tailnet node with the proxy
tag. It asks the host's `tailscaled` (LocalAPI whois) for the tags of the peer address. So the
tailnet policy, which decides who can own the tag, is the trust root. There is no proxy address or
shared secret to configure.

The daemon never trusts the headers on:

- loopback connections,
- relay and hub connections,
- any connection when `tailscaled` does not answer.

## Requirements on the proxy

- Overwrite both headers on every request. Send an empty value, or none, when one does not apply.
  Never pass a client's copy through. Node.js joins repeated headers with `, `: an appended login
  header gives a login that no binding matches, and an appended tags header adds tags. An untagged
  node always gets a login, so a client's tags copy gives both headers, which the daemon refuses.
- Be an HTTP proxy, not a TCP one, so it can set the headers.
- Connect to the daemon directly over the tailnet, from the node that has the tag. A hop in between
  changes the TCP peer.

## Requirements on the daemon host

- The daemon user can reach the `tailscaled` socket.
- The daemon listens on an address that the proxy reaches over the tailnet.

## Operations

- A tag change on the proxy node takes effect within 30 seconds (whois cache per peer address). A
  failed whois is not cached.
- Log lines:
  - At start: `Tailnet proxy headers enabled` (headers, tag), `Tailnet accounts provisioned`
    (principals, bindings), `Revoking the account of a removed principal`,
    `Set the avatar of a principal account`, `Failed to set the avatar of a principal account`.
  - Per connection: `Admitted tailnet binding` (binding, account, permissions),
    `Refused tailnet identity` (identity, refusal), `Refused tailnet binding to a revoked account`,
    `Ignored tailnet proxy headers from an untrusted peer`, and
    `Tailscale whois failed; tailnet proxy headers not trusted`.
- Invite a device to an account: `paseo access ls --json` gives the account id (label = principal
  id without its kind), then `paseo access invite --add-device <accountId>` on the daemon host.
