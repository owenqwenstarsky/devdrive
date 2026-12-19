// An archived video opened from Drive: the Videos player with its chapters, captions and resume, in
// place of the plain <video>. Falls back to the plain element when the video's details can't be read.
import { useEffect, useState } from 'react'
import { videoAction, videoAsset, type VideoDetail } from '../../../contracts/src/videos'
import { Player, resumeAt } from './Player'

export function VideoPreview({ id, src, audio }: { id: string; src: string; audio: boolean }) {
  const [v, setV] = useState<VideoDetail | null>()
  useEffect(() => {
    let live = true
    videoAction<VideoDetail>('video', { id }).then(
      (x) => live && setV(x),
      () => live && setV(null),
    )
    return () => {
      live = false
    }
  }, [id])
  if (v === undefined) return <div className="player" aria-busy="true" />
  if (v === null) return audio ? <audio controls src={src} /> : <video controls src={src} />
  return (
    <Player
      src={src}
      poster={v.thumb ? videoAsset(v.thumb) : undefined}
      title={v.title}
      channel={v.channelName}
      audio={audio || v.audio}
      short={v.kind === 'short'}
      chapters={v.chapters}
      sponsor={v.sponsor}
      sponsorMode="mark"
      subtitles={v.subtitles}
      start={resumeAt(v.progress?.position, v.duration)}
      onProgress={(position, duration) =>
        void videoAction('progress', { id, position, duration }).catch(() => {})
      }
    />
  )
}
