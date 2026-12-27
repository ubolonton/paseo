# Connected host auth retry

A connected host that the destination daemon refuses with an authentication failure keeps
retrying. Upstream stops it in status `error` until the operator changes the registration or
restarts the source daemon ([connected hosts](../../docs/connected-hosts.md#connections-and-recovery)).
A transient refusal, such as one reconnect without a trusted proxy login, then stops all fleet calls
to that host.

## Behavior

- Error code `authentication_failed`: status stays `error` while the host waits, and `nextRetryAt`
  shows the next attempt. Backoff starts at 1.5 s, doubles, and stops at 30 s. It goes back to the
  start when the host comes online.
- Each attempt uses a new client, so a refusal from an earlier attempt does not count against it.
- `server_id_mismatch`, `self_host` and `duplicate_host` stay terminal.
- Wrong credentials now retry every 30 s with no end. Each attempt adds a failed password check on
  the destination. Its attempt limiter delays checks after 3 failures in a minute.

## Log lines

On the source daemon, at warn:

- `Connected host status changed to error`: `registrationId`, `code`, `rejectionReason` and
  `rejectionMessage` (from the destination's hello rejection or close reason), `nextRetryAt`.

On the destination daemon, at warn:

- `Rejected WebSocket connection`: `stage` (`upgrade` or `hello`), `remoteAddress`, `proxyLogin`,
  `reason`. At `upgrade`, `proxyLogin` is the principal header as received. At `hello`, it is the
  login that passed the trust check; `null` means no header or an untrusted peer (see
  [proxy principals](proxy-principals.md#operations)).
- `Evicting sessions after daemon password change`: `sessions`, `reason`. Upstream logs this at
  trace only, and the eviction closes the links with `Incorrect password` or `Password required`.

## Which closes count as an authentication failure

The source client treats a `hello.rejected` frame, or a close with reason `Password required` or
`Incorrect password`, as a hello rejection. The destination sends these:

| Where                                | Close reason                                     | Upstream log      |
| ------------------------------------ | ------------------------------------------------ | ----------------- |
| HTTP upgrade (`verifyClient`)        | none: HTTP 403 or 503, no WebSocket              | warn for 403 only |
| After upgrade, header bearer check   | `Incorrect password` (never `Password required`) | warn              |
| Hello (`admitPendingHello`)          | `Password required` or `Incorrect password`      | none              |
| Password change or reload (eviction) | `Password required` or `Incorrect password`      | trace             |
