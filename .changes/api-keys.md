---
bump: minor
raises: min-server
---
API keys replace Git access tokens. Existing tokens keep working. The app makes Git credentials on the new API keys page, which servers older than this release don't have, so update the server too.
