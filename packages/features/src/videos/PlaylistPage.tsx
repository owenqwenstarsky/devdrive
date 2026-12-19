// A playlist, in its own order. Watching from here plays through the playlist.
import { useState } from 'react'
import { ExternalLink, ListVideo, Play, Settings2 } from 'lucide-react'
import { videoAction, type PlaylistPage, type VideoCard } from '../../../contracts/src/videos'
import { Empty, Loading } from '../../../ui/src/Parts'
import { Description } from './description'
import { plural } from './format'
import { useAct, usePaged } from './Home'
import { SourceSettings } from './SourceSettings'
import { VideoGrid, watchPath } from './VideoCard'
import type { VideoProps } from './Videos'

export function PlaylistView(p: VideoProps & { id: string }) {
  const [head, setHead] = useState<PlaylistPage>(),
    [missing, setMissing] = useState(false),
    [settings, setSettings] = useState(false)
  const list = usePaged<VideoCard & { position: number }>(async (after) => {
    try {
      const r = await videoAction<PlaylistPage>('playlist', { id: p.id, ...(after && { after }) })
      if (!after) setHead(r)
      return r.page
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        setMissing(true)
        return { items: [], next: null }
      }
      throw e
    }
  }, p.run)
  const act = useAct(p.run, p.notify, list.reload)
  if (missing)
    return (
      <Empty icon={ListVideo} title="This playlist isn’t available">
        <p>Nothing from it is archived where you can see it.</p>
      </Empty>
    )
  if (!head || !list.page) return <Loading />
  const first = list.page.items.find((v) => v.item)
  const x = head.playlist
  return (
    <div className="playlist-page">
      <div className="page-head">
        <div>
          <h1>{x.title}</h1>
          <p className="lede">
            {x.channel && (
              <button
                className="flat channel-link"
                onClick={() => p.go('/videos/channel/' + x.channel!.id)}
              >
                {x.channel.title}
              </button>
            )}
            {head.source && ' · ' + plural(head.source.counts.done, 'video') + ' archived'}
          </p>
        </div>
        <div className="actions">
          {first && (
            <button className="primary" onClick={() => p.go(watchPath(first.id, x.id))}>
              <Play /> Play all
            </button>
          )}
          {head.source && (
            <button onClick={() => setSettings(true)}>
              <Settings2 /> Archive settings
            </button>
          )}
          <a className="button" href={x.url} target="_blank" rel="noreferrer noopener">
            <ExternalLink /> Open on YouTube
          </a>
        </div>
      </div>
      {x.description && <Description text={x.description} />}
      <VideoGrid
        items={list.page.items}
        next={list.page.next}
        more={list.more}
        go={p.go}
        act={act}
        playlist={x.id}
        empty={<p className="muted">No videos here yet.</p>}
      />
      {settings && head.source && (
        <SourceSettings
          s={p.s}
          source={head.source}
          run={p.run}
          close={() => setSettings(false)}
          changed={(next) => {
            if (!next) p.notify('Stopped archiving ' + x.title)
            void list.reload()
          }}
        />
      )}
    </div>
  )
}
