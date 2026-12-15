import { afterAll, beforeEach, describe, expect, mock, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"

import { ServerFunctionClientError } from "@/lib/server-function-error"
import { createCommentAtom, submitCommentAtom, type CommentPage } from "@/lib/social-panel-atoms"
import * as social from "@/server/social"
import { effectTest } from "@/tests/effect-test"
import { runTestPromise } from "@/tests/run-test-effect"
import { settle, utcDate } from "@/tests/test-time"

const createComment = spyOn(social, "createComment")
const toastError = spyOn(toast, "error")

/** Submits a comment the way the panel does, with the comment atom as the mutation function. */
function submit(registry: AtomRegistry.AtomRegistry) {
  const queryClient = new QueryClient()
  const added: CommentPage[] = []
  const onPosted = mock(() => undefined)
  const postComment = mock((input: { content: string; parentCommentId?: string }) => {
    const atom = createCommentAtom("post-1")
    registry.set(atom, { ...input, queryClient })
    return runTestPromise(AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }))
  })
  registry.mount(createCommentAtom("post-1"))
  registry.mount(submitCommentAtom("post-1"))
  registry.set(submitCommentAtom("post-1"), {
    content: "Nice cat",
    parentCommentId: "parent-1",
    viewerId: "user-1",
    addOptimisticComment: (comment) => {
      added.push(comment)
    },
    postComment,
    onPosted,
  })
  return { added, onPosted, postComment }
}

describe("social panel atoms", () => {
  beforeEach(() => {
    createComment.mockReset()
    toastError.mockReset()
    toastError.mockReturnValue("")
  })

  afterAll(() => {
    createComment.mockRestore()
    toastError.mockRestore()
  })

  effectTest("shows the comment at once and keeps the text when the server refuses it", () =>
    Effect.gen(function* () {
      createComment.mockRejectedValue(
        ServerFunctionClientError.fromDetails({
          code: "FORBIDDEN",
          message: "Comments are closed.",
        }),
      )
      const registry = AtomRegistry.make()
      const { added, onPosted, postComment } = submit(registry)

      // The request and the optimistic row start in the same turn as the submit.
      expect(postComment).toHaveBeenCalledWith({ content: "Nice cat", parentCommentId: "parent-1" })
      expect(added).toHaveLength(1)
      expect(added[0]).toMatchObject({
        content: "Nice cat",
        parentId: "parent-1",
        authorId: "user-1",
        authorName: "You",
        optimistic: true,
      })
      expect(added[0]?.id).toMatch(/^pending-[0-9a-f-]{36}$/u)

      yield* settle
      expect(toastError).toHaveBeenCalledWith("Comments are closed.")
      expect(onPosted).not.toHaveBeenCalled()
    }),
  )

  effectTest("falls back to a general message for internal failures", () =>
    Effect.gen(function* () {
      createComment.mockRejectedValue(new Error("offline"))
      const registry = AtomRegistry.make()
      const { onPosted } = submit(registry)
      yield* settle
      expect(toastError).toHaveBeenCalledWith("The comment could not be posted.")
      expect(onPosted).not.toHaveBeenCalled()
    }),
  )

  effectTest("clears the form once the comment is saved", () =>
    Effect.gen(function* () {
      createComment.mockResolvedValue({
        id: "00000000-0000-4000-8000-000000000001",
        content: "Nice cat",
        parentId: "parent-1",
        createdAt: utcDate("2026-01-01T00:00:00.000Z"),
      })
      const registry = AtomRegistry.make()
      const { onPosted } = submit(registry)
      yield* settle
      expect(onPosted).toHaveBeenCalledTimes(1)
      expect(toastError).not.toHaveBeenCalled()
    }),
  )
})
