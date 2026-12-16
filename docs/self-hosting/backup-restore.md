# Backup and recovery

Schedule downtime. Block new traffic and wait for active uploads, Git pushes, merges and worker tasks to finish. Confirm web, worker and Git are running before using the script. It restarts them on exit. Use Node 24 for manifest verification. Run from the matching checkout with Compose configured. Keep backup paths outside the build context.

`scripts/backup /secure/new-directory` stops writers, leaves PostgreSQL running, and records a database dump, blob and repository archives, schema, image list and SHA-256 checksums. The destination must be new. Interrupted backups without a verified manifest are incomplete. Back up the exact checkout revision, configuration, signing and SSH keys separately in encrypted storage. The archives contain private data. Protect them with encrypted storage and restricted permissions.

Use only trusted archives. On an isolated host, load the same source and settings, prepare matching images, and run `scripts/restore /secure/new-directory restore-trial`. The script checks checksums and the schema and rejects a previously used restore project. It creates new project volumes and starts only the database plus temporary archive readers. If anything fails, retain the original instance and repeat with a new empty project.

Before cutover, use the restore project name consistently with Compose. Verify row counts, every current file's SHA-256 against its revision, Git refs and integrity, account access, editor versions and shared-folder permissions. Use a distinct port and isolated origin for rehearsal. Do not connect desktop sync clients to a trial instance. Switch traffic only after these checks and a rollback rehearsal. The original instance and volumes remain the rollback point.
