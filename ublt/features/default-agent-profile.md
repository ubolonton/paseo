# Default agent profile

Upstream, the New Agent form starts from the last provider settings used on that client, kept in
the client for all hosts. A choice such as `bypassPermissions` on one host carries to the next. With
this feature, the form starts from the host's first agent profile (`daemon.agentProfiles[0]` in
`config.json`), on every client.

It is the built-in plugin `default-agent-profile`. The daemon serves its client part in the plugin
catalog, so upstream clients run it. It needs no web UI and no client release.

## Behavior

- Applies to the draft composer (new agent in a workspace) and the New workspace screen. A running
  agent's composer is not changed.
- Sets the provider, then the model, mode and thinking that the profile sets. Other profile fields
  (options, system prompt) are not applied.
- Applies once per composer and host, when the composer opens, with or without saved preferences.
  The New workspace host picker applies the new host's profile. After that, a manual choice stays. After an app restart, an open draft applies again, because the
  form forgets its selection.
- A host without profiles: no change.
- The applied values also become the client's saved preferences, as when a user picks them.

## Limitations

- **Approval**: each client asks once per host before it runs the plugin, and the plugin must be on
  each host. See [upstream gaps](../upstream-gaps.md#each-client-approves-the-same-plugin-once-per-host)
  and [composer items](../upstream-gaps.md#composer-items-render-only-on-their-own-host).
- **Phones (compact layout)**: Paseo mounts composer items only while the composer's overflow sheet
  is open. The profile applies when the user first opens the model or settings sheet. An agent
  started without opening it uses the saved preferences.
- **Marker**: the plugin marks a composer as done in the agent metadata key
  `ublt.defaultAgentProfile`. The created agent keeps it.
- **Permissions**: a session needs `daemon.read` to load the plugin and read the profiles. Upstream,
  the catalog needs `daemon.manage`; see [plugin-permissions](plugin-permissions.md).
- If the profile's provider is not ready, the plugin tries again each second, for 30 tries (about
  30 s). Then it logs that it gave up and leaves the form as it is. A host change or a new profile
  starts again. A manual choice made before the provider is ready is replaced when it becomes ready.
