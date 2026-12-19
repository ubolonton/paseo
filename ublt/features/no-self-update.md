# No self-update

Upstream, a client with `daemon.manage` can tell the daemon to update itself. The daemon runs
`npm install -g @getpaseo/cli@latest`, which installs upstream from the npm registry. A fork install
must not be replaced that way, so the fork turns self-update off.

- The app hides the update action: the daemon advertises `daemonSelfUpdate: false`.
- A `daemon.update.request` fails with "This daemon's install is managed by the host's
  provisioning. Self-update is disabled."

To update, install a new fork release and restart the daemon.
