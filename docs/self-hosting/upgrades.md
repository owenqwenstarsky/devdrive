# Upgrades

Record the installed source revision and images. Review new SQL migrations for compatibility, free space and any manual prerequisites. Make a consistent backup and rehearse restoring it first. Pause traffic, stop web, Git and worker writers, then build the reviewed revision and run its migration service. Check the migration result before restarting dependent services. Never use a schema reset against stored data.

After upgrade verify account access, inherited permissions, blob digests, clone and push, stale merge rejection, editor history and worker recovery using a dedicated test account. If the schema is incompatible with the prior version, roll back using the old code and fresh volumes restored from the pre-upgrade backup. Keep new writes paused until the decision is made.
