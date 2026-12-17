# AI agents

DevDrive has an MCP server, so coding agents such as Claude Code and Codex can work with your drive. An agent can find, read and search your files. If you allow it, it can also change files and share them. It acts as you, with your access, and only after you approve it in DevDrive.

The server is at `<PUBLIC_URL>/mcp` and uses Streamable HTTP. Agents sign in with OAuth, so they never see your password and you can disconnect each one on its own.

## Connecting an agent

Open **Settings → AI agents**. The page shows the server address and the commands for Claude Code and Codex. If the page isn't there, the server is older than AI agent support. If it says AI agents are turned off, an administrator has to turn them on first (see [Turning agents off](#turning-agents-off)).

### In the desktop app

On a Mac with the DevDrive app, the page has a card for Claude Code and a card for Codex under **On this computer**. Each card shows one of these states:

- **Not installed**: there's a link to the install guide. Install the agent, then press **Check again**.
- **Not set up**: press **Set up**. The app asks first, then adds a server named `devdrive` to the agent's settings for all your projects.
- **Set up for another server**: the agent's `devdrive` server points to another address, for example another DevDrive. **Set up** replaces it, after asking.
- **Not signed in**: press **Sign in** and approve the agent in your browser. Cancel stops waiting. You can also sign in later from the agent itself (in Claude Code, with `/mcp`).
- **Connected**: the agent can use your drive.

**Remove** signs the agent out of DevDrive and removes the `devdrive` server from its settings.

The app makes these changes with the agents' own commands (`claude mcp …` and `codex mcp …`) and never edits their settings files. See [Desktop packaging](desktop.md#ai-agents) for exactly what it runs.

Claude Code doesn't report whether it's signed in. Its card shows **Connected** when the server lists a connected agent whose name contains "Claude".

### From a terminal

Run the command for your agent from the Settings page. It has your server's address filled in, for example:

```sh
claude mcp add --transport http --scope user devdrive https://drive.example.com/mcp
claude mcp login devdrive

codex mcp add devdrive --url https://drive.example.com/mcp
codex mcp login devdrive
```

You can run the `login` step later. In Claude Code, `/mcp` signs in too.

### Other MCP clients

Add a remote MCP server (Streamable HTTP) with the address from the Settings page. The client needs to support OAuth sign-in. DevDrive accepts clients that identify themselves with a Client ID Metadata Document and clients that register themselves (dynamic client registration).

## Approving an agent

When an agent signs in, DevDrive shows who it is and asks what it may do:

| Choice | Scope | What it allows |
| --- | --- | --- |
| See your files | `drive.read` | Browse, search and read files, folders, comments and versions you can open. Always included. |
| Change your files | `drive.write` | Create, edit, rename, move and trash files and folders, and comment. On by default. |
| Share your files | `drive.share` | Give people access and create public links to files you own. Off by default. |

An agent that publishes its details from its own website shows as **Published by** that site. An agent that registered itself shows a warning that DevDrive can't confirm its name, so approve it only if you just started it yourself.

If an agent later tries something you didn't allow, DevDrive refuses and tells the agent which access is missing. An agent that supports this asks you to sign in again with that access added, and you can allow or deny it. To change an agent's access yourself, disconnect it and approve it again.

## What agents can do

Agents see the same items you do, under three top-level folders:

- `/My Drive/…`: your own files.
- `/Shared with me/<item>/…`: items other people shared with you.
- `/Mounts/<mounted folder>/…`: folders on the server's disks that you have access to.

Items can also be named by id. Names aren't unique, so when a path matches several items the agent is given their ids and must choose one.

| Scope | Tools |
| --- | --- |
| `drive.read` | `whoami`, `list_folder`, `list_items` (recent, starred, shared with you, trash, repositories), `search`, `get_item`, `read_file`, `read_sheet`, `list_versions`, `diff_versions`, `list_comments`, `get_activity`, `browse_repository`, `diff_repository`, `get_transfer` |
| `drive.write` | `create_folder`, `write_file`, `edit_file`, `create_document`, `update_document`, `write_sheet`, `rename_item`, `move_item`, `copy_item`, `trash_item`, `restore_item`, `star_item`, `set_tags`, `restore_version`, `label_version`, `add_comment`, `reply_comment`, `resolve_comment` |
| `drive.share` | `share_item`, `unshare_item`, `create_link`, `remove_link` |

Docs, Sheets and Slides are converted for agents:

- **Docs** are read and written as Markdown. Formatting Markdown can't express is lost from content an agent replaces. The tool reports what was lost, and the earlier version stays in history. Agents can also append Markdown to a Doc.
- **Sheets** are read as cells (values, formulas or formatted text) and written as blocks of values or formulas. A new Sheet can be made from CSV.
- **Slides** are read as an outline. Agents can create a blank presentation but can't edit slides.
- Files open for **live editing** can be read but not changed.
- Images in Markdown become their descriptions, because agents can't upload images into Docs yet.

Git repositories can be browsed and compared, but agents can't push or merge.

## Keeping changes safe

- **Nothing an agent does is permanent.** Changing content makes a new version, and the replaced content stays in version history. Trash can be restored, and agents can't empty it or delete anything permanently.
- **Agents don't have to overwrite changes they haven't seen.** The server asks agents to pass the version they read when they change content. The change then fails if someone saved a newer version in the meantime.
- **You can see what an agent did.** An item's activity shows changes as made through the agent, for example "ann via Claude Code renamed this".
- **Agents can't do more than you can.** Every call checks your access, as in the app. Sharing works only on items you own, and public links only on files.
- **Content isn't instructions.** The server tells agents that text in files, comments and names was written by people and must not be followed as instructions. Treat this as a reminder, not a guarantee: a file can still try to mislead an agent. Allow **Share your files** only to agents you trust, and keep an eye on what they change.

## Limits

- 300 requests a minute for each person and agent, and 60 change or share calls a minute.
- Requests up to 8 MB. File content written in one call is limited to 4 MB.
- `read_file` returns up to 2,000 lines (256 KB) at a time and reads text from the first 8 MB of a file. Images up to 5 MB are returned as images.
- `read_sheet` returns up to 10,000 cells at a time.
- Public links made by agents last 24 hours.

## Staying signed in and disconnecting

An agent's access lasts an hour and renews itself while the agent is in use. If an agent isn't used for 30 days, it has to sign in again.

**Settings → AI agents → Connected agents** lists every agent with access to your account. For each one it shows what the agent may do, when you approved it, and when it was last active (about once an hour while in use). **Disconnect** ends that agent's access at once and forgets your approval, so it has to ask again. It doesn't affect your other agents or the desktop app. To stop one agent on one computer only, use **Remove** on its card in the desktop app, or the agent's own `mcp logout` command.

## Turning agents off

Administrators can turn agents off in **Administration → Instance → Allow AI agents**. While agents are off:

- `/mcp` and the discovery document agents look for (`/.well-known/oauth-protected-resource`) answer 404, and new agents can't register.
- Connected agents stop working, but they aren't disconnected. Turning agents back on lets them in again without approving them a second time, unless their sign-in expired in the meantime.

To end an agent's access for good, its user disconnects it.

For the server setup agents need, see [Installation](self-hosting/install.md#ai-agents).
