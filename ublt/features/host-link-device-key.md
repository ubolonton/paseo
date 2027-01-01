# Host link device key

A connected-host link (`paseo host add`) signs in to the destination daemon with a device key of
its own, as any client does. Upstream links have no key store, so without a daemon password they
cannot sign in to a protected daemon. The key is paired once per source and destination pair, with
an invite to the account of the source host's principal (`host:<hostname>`, see
[tailnet accounts](tailnet-accounts.md)).

## Pairing a link

1. On the destination host, find the account id of the source host's principal and make an invite:

   ```sh
   paseo access ls --json     # the account with label host:<source hostname>
   paseo access invite --add-device <accountId> --expires 1h --json   # prints the token
   ```

2. On the source host, add the link with the invite in the connection, or replace the connection of
   an existing link:

   ```sh
   paseo host add 'tcp://<destination>:6767?invite=<token>' --label <destination>
   paseo host update <registration-id> --connection 'tcp://<destination>:6767?invite=<token>'
   ```

   `ws://` and `wss://` connections take `?invite=<token>` too.

When the destination redeems the invite, the link saves its new key and removes the invite from the
saved connection (`hosts.json`). Later connections and restarts sign in with the key.

## Behavior

- Keys: `$PASEO_HOME/hosts.json.device-keys/client-keypair.json.hosts/<sha256(serverId)>.json`, one
  per destination daemon. Like `hosts.json`, no client can read them through the daemon. They are
  separate from the local CLI's keys, so the CLI on the host does not sign in as the host.
- Device label on the destination: `<source daemon label> (host link)`.
- A link whose connection has a password uses the password and no key, as upstream. A password
  sign-in with a key can save an Owner key on the destination.
- A link with an invite pairs a new key (upstream `deviceAuthMode: "enroll"`), so a second invite
  moves the link to another account.
- A refused invite (expired, used, wrong) is an `authentication_failed` error. The link retries
  ([connected host auth retry](connected-host-auth-retry.md)) with the same invite until you
  replace the connection.
- Relay pairing URLs carry the invite in the offer. The link does not remove it from the saved
  connection.
