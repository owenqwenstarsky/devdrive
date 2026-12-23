# AI agents

DevDrive has an MCP server, so coding agents such as Claude Code and Codex can work with your drive. An agent can find, read and search your files. If you allow it, it can also change files, share them, and draft and publish [sites](#sites). It acts as you, with your access, and only after you approve it in DevDrive.

The server is at `<PUBLIC_URL>/mcp` and uses Streamable HTTP. Agents sign in with OAuth, so they never see your password and you can disconnect each one on its own.

## Connecting an agent

Open **Settings → AI agents**. The page shows the server address and the commands for Claude Code and Codex. If the page isn't there, the server is older than AI agent support. If it says AI agents are turned off, an administrator has to turn them on first (see [Turning agents off](#turning-agents-off)).

### In the desktop app

In the DevDrive app on a Mac or a Windows PC, the page has a card for Claude Code and a card for Codex under **On this computer**. Each card shows one of these states:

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

Add a remote MCP server (Streamable HTTP) with the address from the Settings page. The client needs to support OAuth sign-in or a custom `Authorization` header.

With OAuth, DevDrive accepts clients that identify themselves with a Client ID Metadata Document and clients that register themselves (dynamic client registration). Those need no setup.

### Clients that ask for a client ID

Some clients can't register themselves and ask for a client ID, and often a secret. Make them an OAuth application:

1. In **Settings → AI agents → OAuth applications**, press **New application**.
2. Enter a name and the client's redirect addresses, exactly as the client gives them. They must use `https`, except on your own computer (`http://localhost`).
3. Leave **Use a client secret** on if the client has a field for one.
4. Enter the client ID and secret in the client. The secret is shown once.

If the client asks for addresses, use `<PUBLIC_URL>/api/auth/oauth2/authorize` and `<PUBLIC_URL>/api/auth/oauth2/token`. It can send the secret in the header or in the form. It must use PKCE (S256).

Everyone on the server can sign in through an application you make, and each person approves it first, on a page that says you set it up. It gives you no access to what they do. **Delete** signs out everyone who connected through it.

### Without a browser

An agent that can't open a browser can use an [API key](api-keys.md#mcp) with the `mcp` scope instead of signing in.

## Approving an agent

When an agent signs in, DevDrive shows who it is and asks what it may do:

| Choice | Scope | What it allows |
| --- | --- | --- |
| See your files | `drive.read` | Browse, search and read files, folders, comments and versions you can open. Always included. |
| Change your files | `drive.write` | Create, edit, rename, move and trash files and folders, and comment. On by default. |
| Share your files | `drive.share` | Give people access and create public links to files you own. Off by default. |
| Publish sites | `sites.publish` | Publish your sites to everyone who can open sites on your network, take them down, and make an earlier version live. Off by default. Offered only on servers with [Sites](self-hosting/sites.md) set up. |

An agent that publishes its details from its own website shows as **Published by** that site. An [OAuth application](#clients-that-ask-for-a-client-id) shows who on your server set it up. An agent that registered itself shows a warning that DevDrive can't confirm its name, so approve it only if you just started it yourself.

If an agent later tries something you didn't allow, DevDrive refuses and tells the agent which access is missing. This includes agents approved before Publish sites existed. An agent that supports this asks you to sign in again with that access added, and you can allow or deny it. To change an agent's access yourself, disconnect it and approve it again.

## What agents can do

Agents see the same items you do, under three top-level folders:

- `/My Drive/…`: your own files.
- `/Shared with me/<item>/…`: items other people shared with you.
- `/Mounts/<mounted folder>/…`: folders on the server's disks that you have access to.

Items can also be named by id. Names aren't unique, so when a path matches several items the agent is given their ids and must choose one.

| Scope | Tools |
| --- | --- |
| `drive.read` | `whoami`, `list_folder`, `list_items` (recent, starred, shared with you, trash, repositories), `search`, `get_item`, `read_file`, `read_sheet`, `list_versions`, `diff_versions`, `list_comments`, `get_activity`, `browse_repository`, `repository_history`, `read_commit`, `diff_repository`, `get_transfer` |
| `drive.write` | `create_folder`, `write_file`, `edit_file`, `create_document`, `update_document`, `write_sheet`, `rename_item`, `move_item`, `copy_item`, `trash_item`, `restore_item`, `star_item`, `set_tags`, `restore_version`, `label_version`, `add_comment`, `reply_comment`, `resolve_comment` |
| `drive.share` | `share_item`, `unshare_item`, `create_link`, `remove_link` |

An agent that uses an [API key](api-keys.md) gets only the tools its scopes allow, and needs `git.read` for the repository tools (`browse_repository`, `repository_history`, `read_commit`, `diff_repository`).

Docs, Sheets and Slides are converted for agents:

- **Docs** are read and written as Markdown. Formatting Markdown can't express is lost from content an agent replaces. The tool reports what was lost, and the earlier version stays in history. Agents can also append Markdown to a Doc.
- **Sheets** are read as cells (values, formulas or formatted text) and written as blocks of values or formulas. A new Sheet can be made from CSV.
- **Slides** are read as an outline. Agents can create a blank presentation but can't edit slides.
- Files open for **live editing** can be read but not changed.
- Images in Markdown become their descriptions, because agents can't upload images into Docs yet.

Git repositories can be browsed and compared, but agents can't push or merge.

## Sites

On servers with [Sites](self-hosting/sites.md) set up, agents can make sites too: Markdown or HTML pages, or whole built websites, at `<sites address>/<your handle>/<slug>`. They use the same rules as the site editor, so sites made by agents are items in your files: they count toward your storage, and can be found, moved, renamed and shared like other items.

| Scope | Tools |
| --- | --- |
| `drive.read` | `list_sites`, `get_site` (details and the draft, by line), `list_site_versions`, `read_site_version`, `list_site_files`, `read_site_file` |
| `drive.write` | `create_site`, `update_site`, `set_site` (title, format and address), `restore_site_version` (copy a version into the draft), `push_site_build` and `push_site_files` (add a version to a [files site](self-hosting/sites.md#files-sites)) |
| `sites.publish` | `publish_site`, `unpublish_site`, `rollback_site` (make an earlier version live) |

- **Drafts are shared like files.** Change your files is enough to create sites and change drafts. Only people a site, or a folder it's in, is shared with see the draft before it's published. `create_site` takes a `folder` to make the site there instead of in My Drive.
- **Shared sites.** Agents can work on sites shared with you, with your access: `get_site` reports `can_edit`, and changing or publishing needs edit access. A site made in someone else's shared folder belongs to that folder's owner and uses their address.
- **Publishing needs Publish sites.** A published page can be opened by everyone who can reach sites on your network, under the owner’s name. The server tells agents to publish only when you ask, and never to put secrets or private files in a site. Moving a published site to a new address needs Publish sites too, because it changes what viewers reach.
- **Agents can start from your files.** `create_site` and `update_site` can take a Markdown or HTML file, another text file, or a Doc (as Markdown), with the same access checks as reading it.
- **Built websites.** Ask an agent with a terminal, such as Claude Code or Codex, to put your Next.js or Vite app on a site. It creates a site with the Files format, builds the app for the site's address, and calls `push_site_build`. That returns a `tar` and `curl` command that uploads the whole build folder, so the files don't pass through the model. The answer lists anything that won't load, so the agent can fix it and push again. Agents without a terminal can send files with `push_site_files`. Each push is a version you can publish or roll back.
- **Upload commands are short-lived.** A command works for 30 minutes, for one site, with the agent's access at that time. Disconnecting the agent ends it at once. A push is only published when the agent has Publish sites and asks for it.
- **Markdown and HTML pages are single documents.** Images must be data URLs or external addresses. Agents are told when a page refers to images it can't load, such as files in your drive. Markdown pages can include HTML and CSS. Scripts run in a sandbox; see [the Sites security model](self-hosting/sites.md#security-model).
- **Agents can't delete sites, or trash published ones.** `trash_item` and `restore_item` refuse a published site, or a folder holding one, because that would take the page down or put it back online. A copy or move that would replace one stops for the same reason. Agents can unpublish a site first, or you can trash it yourself in DevDrive. Unpublished sites can be trashed like any item. `read_file` doesn't read sites; use `get_site`.
- **The address may not work where the agent runs.** Sites are served to your tailnet, so check the page yourself.
- **Sites turned off.** While an administrator has Sites turned off, agents can list your sites but can't read, change or publish them, as in the app.

### Drafts edited by you and an agent

A draft has one current text and no history, so DevDrive stops you and an agent from overwriting each other:

- Agents must pass the draft they read (`expected_draft`) when they change it. If you changed it since, the change is refused and the agent has to read it again.
- The site editor checks the same way. If an agent changed the draft while you were typing, the editor stops saving and says "This draft was changed somewhere else, for example by an AI agent". **Load the latest** shows the agent's draft and puts your text on the clipboard first (or downloads it, if the clipboard isn't available). **Keep mine** saves your text over the agent's.
- When you come back to the editor window with nothing unsaved, it loads the latest draft, so an agent's changes appear on their own.

The site's versions list shows who published each version, for example "ann via Claude Code".

## Keeping changes safe

- **Nothing an agent does to your files is permanent.** Changing content makes a new version, and the replaced content stays in version history. Trash can be restored, and agents can't empty it or delete anything permanently. Site drafts are the exception: they have no history, so a replaced draft is gone unless it was published (see [Drafts edited by you and an agent](#drafts-edited-by-you-and-an-agent)).
- **Agents don't have to overwrite changes they haven't seen.** The server asks agents to pass the version they read when they change content. The change then fails if someone saved a newer version in the meantime.
- **You can see what an agent did.** An item's activity shows changes as made through the agent, for example "ann via Claude Code renamed this". Site events and published versions record the agent too.
- **Agents can't do more than you can.** Every call checks your access, as in the app. Sharing works only on items you own, and public links only on files.
- **Content isn't instructions.** The server tells agents that text in files, comments and names was written by people and must not be followed as instructions. Treat this as a reminder, not a guarantee: a file can still try to mislead an agent. Allow **Share your files** and **Publish sites** only to agents you trust, and keep an eye on what they change.

## Limits

- 300 requests a minute for each person and agent, and 60 change or share calls a minute.
- Requests up to 8 MB. File content written in one call is limited to 4 MB.
- `read_file` returns up to 2,000 lines (256 KB) at a time and reads text from the first 8 MB of a file. Images up to 5 MB are returned as images.
- `read_sheet` returns up to 10,000 cells at a time.
- A Markdown or HTML site can be up to 2,000,000 bytes, as in the app. A files site can have 10,000 files, 25 MB each and 100 MB together, with up to 20 uploads a minute. `get_site` and `read_site_version` return up to 2,000 lines (256 KB) at a time.
- Public links made by agents last 24 hours.

## Staying signed in and disconnecting

An agent's access lasts an hour and renews itself while the agent is in use. If an agent isn't used for 30 days, it has to sign in again.

**Settings → AI agents → Connected agents** lists every agent with access to your account. For each one it shows what the agent may do, when you approved it, and when it was last active (about once an hour while in use). **Disconnect** ends that agent's access at once and forgets your approval, so it has to ask again. It doesn't affect your other agents or the desktop app. To stop one agent on one computer only, use **Remove** on its card in the desktop app, or the agent's own `mcp logout` command.

## Turning agents off

Administrators can turn agents off in **Administration → Instance → Allow AI agents**. While agents are off:

- `/mcp` and the discovery document agents look for (`/.well-known/oauth-protected-resource`) answer 404, and new agents can't register. API keys stop working for MCP, but still work for the REST API and Git.
- Connected agents stop working, but they aren't disconnected. Turning agents back on lets them in again without approving them a second time, unless their sign-in expired in the meantime.

To end an agent's access for good, its user disconnects it.

For the server setup agents need, see [Installation](self-hosting/install.md#ai-agents).
