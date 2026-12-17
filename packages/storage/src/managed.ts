// Managed storage adapter: content-addressed blobs and revisions under BLOB_ROOT. The
// implementation lives in local.ts and is unchanged for existing rows.
export { begin, transfer, download, entries, archive, respond, limited, file, root } from './local'
