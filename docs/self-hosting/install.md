# Installing a private test instance

This procedure starts containers, applies migrations and writes persistent volumes. Use a new host or isolated project with disposable data for the first run. These instructions have not been deployment-tested.

1. Install Docker with Compose v2. Copy .env.example to .env and restrict it to the operator. Use separate random 32-byte hex values for POSTGRES_PASSWORD, BETTER_AUTH_SECRET, GIT_SECRET and BOOTSTRAP_SECRET. Compose builds the database connection from the password. The example DATABASE_URL and directory variables are only for local processes.
2. Set PUBLIC_URL to the exact external origin including scheme and port, without a path. The default is http://localhost:3000. Set PORT to change the loopback host binding. Compose starts PostgreSQL, waits for readiness, runs migrations and then starts web, worker and Git. Only the web port is published.
3. From the checkout run `docker compose up -d --build`. Check `docker compose ps -a` and migration exit status. The database, blobs and bare repositories persist in separate named volumes. Do not use down -v for routine maintenance.
4. Visit the configured origin. Create the first user using BOOTSTRAP_SECRET. Only the first setup can create an administrator. Replace the bootstrap value in the operator configuration after setup. Keep it nonempty. Create subsequent one-use invitations in Administration → Users and provide the 24-hour code to the intended recipient privately.
5. For remote access terminate TLS at a trusted reverse proxy. Preserve Host and Origin, forward the original scheme, allow the OAuth endpoints, pass Authorization and Range, disable caching of private content, and stream request and response bodies. Allow at least 5 MiB for the application API and a separate Git request limit appropriate for your pushes. Set appropriate transfer timeouts. Keep Git RPC, worker, volumes and PostgreSQL private. Never record authorization headers, token-bearing URLs, callback queries or request bodies in logs.

## Git

Create a repository with a lowercase slug. Its clone path is /git/owner/slug.git. Use the account handle and a personal token from Security & devices as the HTTPS password. Enable writes on that token to push. The clone URL stays stable when you rename or move the item. The first branch should be main. Direct push protection currently covers every branch in a repository, so leave it off when contributing branches directly.

Optional SSH requires a Compose override on the git service. Mount a dedicated SSH host private key read-only, readable by the container's node UID, set SSH_HOST_KEY to that mounted path, and publish port 2222 only on an intended interface. Register a personal Ed25519 public key under Security. Verify the server host fingerprint independently before using ssh://git@host:2222/owner/slug.git. Preserve host identity across upgrades. No interactive shell is provided.
