# Upgrades

Record the installed source revision and images. Review new SQL migrations for compatibility, free space and any manual prerequisites. Make a consistent backup and rehearse restoring it first. Pause traffic, stop web, Git and worker writers, then build the reviewed revision and run its migration service. Check the migration result before restarting dependent services. Never use a schema reset against stored data.

After upgrade verify account access, inherited permissions, blob digests, clone and push, stale merge rejection, editor history and worker recovery using a dedicated test account. If the schema is incompatible with the prior version, roll back using the old code and fresh volumes restored from the pre-upgrade backup. Keep new writes paused until the decision is made.

## Editor overhaul (migration 0003)

The migration adds the `EditorRoom`, `EditorUpdate`, `Notification` and `Preference` tables and new comment columns. It does not rewrite stored files: older documents, spreadsheets and presentations open as they are and move to the new format the next time someone saves them.

Live editing keeps shared changes in `EditorRoom` and `EditorUpdate` until someone chooses Save version. Before an upgrade, ask editors to choose Save version on each live file. Then stop the web process, which hosts the live rooms, so no update arrives while the migration runs. Connected editors show "Reconnecting" and keep their unsent changes in the browser or the desktop cache, then send them when the server is back. Changes from an older generation of a room are rejected rather than applied, so restoring a version during the upgrade window cannot silently mix content.

Live rooms run inside the web process, so run one web instance per deployment. A second instance would host its own rooms and its editors would not see each other. Set `DEVDRIVE_EDITOR_FLAGS`, for example `doc:collab=0`, to stop new live sessions for a kind of file. Rooms that are already live keep working until someone turns live editing off.
