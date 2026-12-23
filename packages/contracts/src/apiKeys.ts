// API keys: what they can be allowed to do, and how a request says who an instance key acts as.
// Shared by the server, which enforces the scopes, and the settings pages, which explain them.

/** Scopes any key can have. They work within what the person the key acts as may do. */
export const USER_SCOPES = [
  'mcp',
  'drive.read',
  'drive.write',
  'drive.share',
  'sites.publish',
  'git.read',
  'git.write',
] as const
/** Scopes only instance keys can have. All but users.impersonate act on the instance itself. */
export const INSTANCE_SCOPES = [
  'users.impersonate',
  'instance.read',
  'instance.write',
  'users.write',
  'mounts.write',
] as const
export type UserScope = (typeof USER_SCOPES)[number]
export type InstanceScope = (typeof INSTANCE_SCOPES)[number]
export type ApiScope = UserScope | InstanceScope
export const isUserScope = (s: string): s is UserScope => (USER_SCOPES as readonly string[]).includes(s)
export const isApiScope = (s: string): s is ApiScope =>
  isUserScope(s) || (INSTANCE_SCOPES as readonly string[]).includes(s)

export const SCOPE_INFO: Record<ApiScope, { label: string; detail: string }> = {
  mcp: {
    label: 'Use MCP',
    detail: 'Connect AI agents to the MCP server. The other choices decide which tools they get.',
  },
  'drive.read': {
    label: 'Read files',
    detail: 'Browse, search and download files, folders, comments and versions.',
  },
  'drive.write': {
    label: 'Change files',
    detail: 'Upload, create, edit, rename, move and trash files and folders, and comment.',
  },
  'drive.share': {
    label: 'Share files',
    detail: 'Give people access and create public links.',
  },
  'sites.publish': {
    label: 'Publish sites',
    detail: 'Publish sites, take them down, and make an earlier version live.',
  },
  'git.read': {
    label: 'Read repositories',
    detail: 'Clone and fetch over HTTPS, and browse repositories.',
  },
  'git.write': {
    label: 'Change repositories',
    detail: 'Push over HTTPS, merge, and manage branches and releases.',
  },
  'users.impersonate': {
    label: 'Act as people',
    detail: 'Send requests as the person they name, with that person’s access.',
  },
  'instance.read': {
    label: 'Read administration',
    detail: 'See accounts, activity, failed jobs, mounted folders and everyone’s list of sites.',
  },
  'instance.write': {
    label: 'Change the instance',
    detail: 'Change instance settings, and unpublish or delete anyone’s site.',
  },
  'users.write': {
    label: 'Manage accounts',
    detail: 'Create invitations and change storage quotas.',
  },
  'mounts.write': {
    label: 'Manage mounted folders',
    detail: 'Add and remove mounted folders, and choose who can open them.',
  },
}

const IMPLIED: Partial<Record<ApiScope, ApiScope>> = {
  'drive.write': 'drive.read',
  'drive.share': 'drive.read',
  'sites.publish': 'drive.read',
  'git.write': 'git.read',
}
/** The scopes with the reading each one needs, in display order and without repeats. */
export function withImplied(scopes: Iterable<ApiScope>): ApiScope[] {
  const all = new Set(scopes)
  for (const s of [...all]) if (IMPLIED[s]) all.add(IMPLIED[s])
  return [...USER_SCOPES, ...INSTANCE_SCOPES].filter((s) => all.has(s))
}

/** Names the person an instance key acts as: a handle or an email address. */
export const ACT_AS_HEADER = 'X-DevDrive-User'

export type ApiKeyInfo = {
  id: string
  name: string
  /** Last characters of the key. Empty for keys that were Git access tokens. */
  hint: string
  instance: boolean
  scopes: ApiScope[]
  /** Instance keys that act as people: anyone, or only `users`. */
  anyone: boolean
  users: { id: string; handle: string }[]
  /** Handle of the person who made it. */
  creator: string
  created: string
  /** Null when it never expires. */
  expires: string | null
  expired: boolean
  /** When it was last used, to the minute. */
  used: string | null
}
/** An instance key that acted as the person asking. */
export type ActedAs = { name: string; creator: string; first: string; last: string }
export type ApiKeyList = { keys: ApiKeyInfo[]; acted: ActedAs[] }
/** A new key, with the secret that is only shown once. */
export type NewApiKey = { key: ApiKeyInfo; secret: string }
