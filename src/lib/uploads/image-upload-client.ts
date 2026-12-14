import { Effect, Option, Schema } from "effect"

/** An upload failed or was cancelled. The message is shown to the author. */
export class UploadClientError extends Schema.TaggedError<
  UploadClientError,
  { readonly brand: unique symbol }
>()("UploadClientError", { message: Schema.String }) {}

export function uploadClientError(message: string) {
  return UploadClientError.make({ message })
}

function rejectedUploadMessage(status: number) {
  if (status === 400)
    return "This image did not match its file type or could not be checked. Try saving it again as JPG or PNG."
  if (status === 413) return "This image is larger than 15 MB."
  if (status === 429) return "Too many uploads were started at once. Wait a minute and try again."
  return "The image upload was rejected. Try again."
}

const decodeErrorMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })),
)

function responseError(status: number, body: string) {
  return uploadClientError(
    decodeErrorMessage(body).pipe(
      Option.match({
        // Use the status-based message for non-JSON responses.
        onNone: () => rejectedUploadMessage(status),
        onSome: ({ error }) => error.message,
      }),
    ),
  )
}

/**
 * Sends a request with XMLHttpRequest, which reports upload progress that fetch cannot.
 * Interrupting the effect aborts the request.
 */
export function sendWithProgress(
  build: (request: XMLHttpRequest) => XMLHttpRequestBodyInit,
  options: {
    readonly onProgress: (percentage: number) => void
    readonly rejected: (request: XMLHttpRequest) => UploadClientError
    readonly interrupted: string
  },
) {
  return Effect.callback<undefined, UploadClientError>((resume) => {
    const request = new XMLHttpRequest()
    const body = build(request)
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) options.onProgress((event.loaded / event.total) * 100)
    })
    request.addEventListener("load", () => {
      resume(
        request.status >= 200 && request.status < 300
          ? Effect.undefined
          : Effect.fail(options.rejected(request)),
      )
    })
    request.addEventListener("error", () => {
      resume(Effect.fail(uploadClientError(options.interrupted)))
    })
    request.send(body)
    return Effect.sync(() => {
      request.abort()
    })
  })
}

/** Uploads an image to its upload slot. Interrupting the effect cancels the upload. */
export function uploadImage(
  uploadUrl: string,
  file: File,
  metadata: { filename: string; mimeType: string },
  onProgress: (percentage: number) => void,
) {
  return sendWithProgress(
    (request) => {
      request.open("PUT", uploadUrl)
      request.setRequestHeader("Content-Type", metadata.mimeType)
      request.setRequestHeader("X-File-Name", encodeURIComponent(metadata.filename))
      return file
    },
    {
      onProgress,
      rejected: (request) => responseError(request.status, request.responseText),
      interrupted: "The image upload was interrupted. Try again.",
    },
  )
}

/**
 * Runs an upload step until `signal` aborts. Aborting interrupts the step and fails with `message`,
 * and so does a step that finishes after the abort, so a cancelled upload is never used.
 */
export function cancelOnAbort<A, E>(
  effect: Effect.Effect<A, E>,
  signal: AbortSignal,
  message: string,
) {
  const cancelled = Effect.callback<never, UploadClientError>((resume) => {
    const abort = () => {
      resume(Effect.fail(uploadClientError(message)))
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    return Effect.sync(() => {
      signal.removeEventListener("abort", abort)
    })
  })
  return Effect.raceFirst(effect, cancelled).pipe(
    Effect.tap(() => (signal.aborted ? Effect.fail(uploadClientError(message)) : Effect.void)),
  )
}
