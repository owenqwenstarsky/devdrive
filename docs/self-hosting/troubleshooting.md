# Troubleshooting

- **Setup fails** — Check migration completion, nonempty random secrets, the configured public origin and whether the first admin already exists. Further accounts need invitations.
- **Upload stalls** — Check disk space, quota including versions and pending reservations, proxy body limits, timeouts and blob volume permissions. Reselect the same file in the same tab to resume. Incomplete reservations age out after 24 hours.
- **Search misses text** — Wait for indexing and inspect Administration → Logs for failed worker jobs. Filenames and tags are matched separately. Only bounded text excerpts are indexed.
- **Git rejects writes** — Check remote slug, write scope, inherited edit rights, repository push protection and Git service connectivity. Refresh the review after branch changes. An interrupted merge attempt can take two minutes to reconcile.
- **Desktop sign-in fails** — Verify the HTTPS origin and local browser loopback access. Unlock the OS credential store. Revoking desktop access currently invalidates all desktop grants on the account.
- **Sync needs review** — Pause it before inspecting conflicts. Preserve local files with .devdrive-conflict- and .devdrive-previous- suffixes. A missing root or access change requires reselecting folders after checking the local disk. Deletions do not propagate.
- **Operator diagnostics** — Check service logs and exit statuses locally. Redact credentials, private file names and addresses before sharing diagnostics.
