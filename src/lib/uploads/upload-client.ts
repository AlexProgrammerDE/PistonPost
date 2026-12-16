import { Effect } from "effect"
import { DetailedError, Upload } from "tus-js-client"

import { sendWithProgress, uploadClientError } from "./image-upload-client"

export { cancelOnAbort, UploadClientError, uploadImage } from "./image-upload-client"

export type VideoUploadProtocol = "multipart" | "tus"

function rejectedUploadMessage(status: number) {
  if (status === 400) {
    return "Cloudflare could not accept this video. Check its format and 10-minute limit."
  }
  if (status === 413) return "This video is larger than 2 GB."
  if (status === 429) return "Too many uploads were started at once. Wait a minute and try again."
  return "The video upload was rejected. Try again."
}

const INTERRUPTED = "The video upload was interrupted. Try again."

/**
 * Uploads a video to Stream. Interrupting the effect cancels the upload, and a tus upload also asks
 * Stream to delete the partial upload.
 */
export function uploadVideo(
  uploadUrl: string,
  protocol: VideoUploadProtocol,
  file: File,
  onProgress: (percentage: number) => void,
) {
  if (protocol === "multipart") {
    return sendWithProgress(
      (request) => {
        const form = new FormData()
        form.append("file", file, file.name)
        request.open("POST", uploadUrl)
        return form
      },
      {
        onProgress,
        rejected: (request) => uploadClientError(rejectedUploadMessage(request.status)),
        interrupted: INTERRUPTED,
      },
    )
  }

  return Effect.callback<undefined, ReturnType<typeof uploadClientError>>((resume) => {
    const upload = new Upload(file, {
      uploadUrl,
      chunkSize: 50 * 1024 * 1024,
      retryDelays: [0, 1000, 3000, 5000, 10_000],
      storeFingerprintForResuming: false,
      removeFingerprintOnSuccess: true,
      metadata: { filename: file.name, filetype: file.type },
      onError: (error) => {
        const status =
          error instanceof DetailedError ? (error.originalResponse?.getStatus() ?? null) : null
        resume(
          Effect.fail(
            uploadClientError(status === null ? INTERRUPTED : rejectedUploadMessage(status)),
          ),
        )
      },
      onProgress: (uploaded, total) => {
        onProgress(total > 0 ? (uploaded / total) * 100 : 0)
      },
      onSuccess: () => {
        resume(Effect.undefined)
      },
    })
    upload.start()
    // A failed delete of the partial upload does not stop the cancellation.
    return Effect.tryPromise({
      try: () => upload.abort(true),
      catch: () => uploadClientError(INTERRUPTED),
    }).pipe(Effect.catch(() => Effect.logDebug("Could not abort interrupted upload")))
  })
}
