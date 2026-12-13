import { MAX_SOURCE_BYTES } from './analysisV1'

// Match the containers accepted by the server. The decoder checks the contents.
export const RECORDING_TYPES =
  '.wav,.mp3,.flac,.ogg,.oga,.opus,.m4a,.mp4,.mov,.webm,.mkv,.mka'

export function recordingError(file: File): string | null {
  if (!file.size) return 'This file is empty. Choose another recording.'
  if (file.size > MAX_SOURCE_BYTES)
    return 'Choose a smaller file. The limit is 50 MiB.'
  if (
    !RECORDING_TYPES.split(',').some((ext) =>
      file.name.toLowerCase().endsWith(ext),
    ) &&
    !/^(audio|video)\/(mpeg|mp4|ogg|flac|x-flac|wav|x-wav|webm|quicktime|x-matroska)$/.test(
      file.type,
    )
  )
    return 'Choose a recording such as MP3, WAV, M4A, FLAC, MP4 or WebM.'
  return null
}
