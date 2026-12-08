import { DetailedError, Upload } from "tus-js-client"

import { UploadClientError } from "./image-upload-client"

export { UploadClientError, uploadImage } from "./image-upload-client"

export type VideoUploadProtocol = "multipart" | "tus"

function rejectedUploadMessage(status: number) {
  if (status === 400) {
    return "Cloudflare could not accept this video. Check its format and 10-minute limit."
  }
  if (status === 413) return "This video is larger than 2 GB."
  if (status === 429) return "Too many uploads were started at once. Wait a minute and try again."
  return "The video upload was rejected. Try again."
}

export function uploadVideo(
  uploadUrl: string,
  protocol: VideoUploadProtocol,
  file: File,
  onProgress: (percentage: number) => void,
  signal?: AbortSignal,
) {
  if (protocol === "multipart") {
    // oxlint-disable-next-line effecttsgo/new-promise -- adapts XMLHttpRequest events, which report upload progress that fetch cannot.
    return new Promise<void>((resolve, reject) => {
      const request = new XMLHttpRequest()
      const form = new FormData()
      form.append("file", file, file.name)
      request.open("POST", uploadUrl)
      request.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable) onProgress((event.loaded / event.total) * 100)
      })
      request.addEventListener("load", () => {
        if (request.status >= 200 && request.status < 300) resolve()
        else reject(new UploadClientError(rejectedUploadMessage(request.status)))
      })
      request.addEventListener("error", () => {
        reject(new UploadClientError("The video upload was interrupted. Try again."))
      })
      request.addEventListener("abort", () => {
        reject(new UploadClientError("The video upload was cancelled."))
      })
      signal?.addEventListener(
        "abort",
        () => {
          request.abort()
        },
        { once: true },
      )
      request.send(form)
    })
  }

  // oxlint-disable-next-line effecttsgo/new-promise -- adapts the tus upload callbacks.
  return new Promise<void>((resolve, reject) => {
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
        reject(
          status === null
            ? new UploadClientError("The video upload was interrupted. Try again.")
            : new UploadClientError(rejectedUploadMessage(status)),
        )
      },
      onProgress: (uploaded, total) => {
        onProgress(total > 0 ? (uploaded / total) * 100 : 0)
      },
      onSuccess: () => {
        resolve()
      },
    })
    signal?.addEventListener(
      "abort",
      () => {
        // Cancellation still rejects when Stream fails to delete the partial upload.
        void upload
          .abort(true)
          .catch(() => undefined)
          .finally(() => {
            reject(new UploadClientError("The video upload was cancelled."))
          })
      },
      { once: true },
    )
    upload.start()
  })
}
