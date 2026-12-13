/** Songbook syncs charts only. Keep the matching playback WAV on this device. */
interface PlaybackCopy {
  pcmSha256: string
  audio: Blob
}

function playbackStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Pick<IDBRequest<T>, 'result'>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('fretbloom-song-playback', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('recordings')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('recordings', mode)
        const request = run(tx.objectStore('recordings'))
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error)
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

export function storePlayback(id: string, copy?: PlaybackCopy) {
  return playbackStore('readwrite', (store) =>
    copy ? store.put(copy, id) : store.delete(id),
  )
}

export async function loadPlayback(
  id: string,
  pcmSha256: string,
  duration: number,
) {
  const copy: PlaybackCopy | undefined = await playbackStore(
    'readonly',
    (store) => store.get(id),
  )
  // The backend renders 24 kHz mono, 16-bit PCM. Never pair a different take with this chart.
  if (
    copy?.pcmSha256 === pcmSha256 &&
    copy.audio instanceof Blob &&
    copy.audio.type === 'audio/wav' &&
    copy.audio.size === 44 + Math.round(duration * 24000) * 2
  )
    return copy.audio
}
