import { useAtomSet } from "@effect/atom-react"
import { useQueryClient } from "@tanstack/react-query"
import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router"
import { useSelector } from "@tanstack/react-store"
import { Effect, Option, Schema } from "effect"
import { FilePenLine, Globe2, Link2, Save, Trash2, TriangleAlert } from "lucide-react"
import { useRef, useState } from "react"

import { ImagePostEditor } from "@/components/ImagePostEditor"
import { FormPageSkeleton } from "@/components/LoadingStates"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Credenza,
  CredenzaClose,
  CredenzaContent,
  CredenzaDescription,
  CredenzaFooter,
  CredenzaHeader,
  CredenzaTitle,
  CredenzaTrigger,
} from "@/components/ui/credenza"
import { Field, FieldGroup, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { UnsavedChangesGuard } from "@/components/unsaved-changes-guard"
import { MAX_POST_MARKDOWN_LENGTH } from "@/domain/validation"
import { useAppForm } from "@/lib/forms/app-form"
import { submitFormAtom } from "@/lib/forms/submit-form-atom"
import { mediaImageUrl } from "@/lib/media-image"
import { loadOwned } from "@/lib/owned-route-failure"
import { readingPageClassName } from "@/lib/page-layout"
import { removePostAtom, savePostAtom } from "@/lib/post-edit-atoms"
import { runRouteEffect } from "@/lib/route-effect"
import type { EditablePostImage } from "@/lib/uploads/post-edit-images"
import { getOwnedPostForEditing } from "@/server/composer"

const titleSchema = Schema.Trim.check(Schema.isMinLength(1, { message: "Add a title." })).check(
  Schema.isMaxLength(100, { message: "Use 100 characters or fewer." }),
)
const textSchema = Schema.Trim.check(
  Schema.isMinLength(1, { message: "Write something before saving." }),
).check(
  Schema.isMaxLength(MAX_POST_MARKDOWN_LENGTH, { message: "Use 10,000 characters or fewer." }),
)
const tagsSchema = Schema.String.pipe(Schema.Array, Schema.mutable)
  .check(Schema.isMinLength(1, { message: "Add at least one tag." }))
  .check(Schema.isMaxLength(5, { message: "Use at most five tags." }))

function focusFirstInvalidField(formElement: HTMLFormElement) {
  const invalid = formElement.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!invalid) return
  const target = invalid.matches("input, textarea, select, button")
    ? invalid
    : invalid.querySelector<HTMLElement>("input, textarea, select, button")
  target?.focus()
}

const decodePostIdParam = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
)

export const Route = createFileRoute("/post_/$postId/edit")({
  loader: ({ params, location }) =>
    runRouteEffect(
      Effect.gen(function* () {
        const id = decodePostIdParam(params.postId)
        if (Option.isNone(id)) return yield* Effect.fail(notFound())
        return yield* loadOwned(
          () => getOwnedPostForEditing({ data: { id: id.value } }),
          location.href,
        )
      }),
    ),
  head: () => ({
    meta: [{ title: "Edit post · PistonPost" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: EditPostRoute,
  pendingComponent: FormPageSkeleton,
})

function EditPostRoute() {
  const post = Route.useLoaderData()
  return <EditPost key={post.id} post={post} />
}

function EditPost({ post }: { post: Awaited<ReturnType<typeof getOwnedPostForEditing>> }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const allowNavigationRef = useRef(false)
  const [preparingImages, setPreparingImages] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{
    filename: string
    progress: number
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const savePost = useAtomSet(savePostAtom, { mode: "promise" })
  const removePost = useAtomSet(removePostAtom)
  const submitForm = useAtomSet(submitFormAtom)
  const allowNavigation = () => {
    allowNavigationRef.current = true
  }
  const form = useAppForm({
    defaultValues: {
      title: post.title,
      textContent: post.textContent ?? "",
      tags: post.tags,
      visibility: post.visibility,
      images: post.images.map((image): EditablePostImage => ({
        clientId: image.id,
        id: image.id,
        filename: image.filename,
        altText: image.altText ?? "",
        previewUrl: mediaImageUrl(image.id, "detail"),
        file: null,
      })),
    },
    onSubmit: ({ value }) =>
      savePost({
        post,
        queryClient,
        allowNavigation,
        setError,
        values: value,
        preparingImages,
        onImageReady: (clientId, id) => {
          form.setFieldValue("images", (items) =>
            items.map((item) => (item.clientId === clientId ? { ...item, id } : item)),
          )
        },
        setUploadProgress,
        openPost: () => navigate({ to: "/post/$postId", params: { postId: post.id } }),
      }),
  })

  const isSubmitting = useSelector(form.store, (state) => state.isSubmitting)

  return (
    <main className={readingPageClassName}>
      <header className="mb-6">
        <h1 className="font-heading text-3xl font-bold tracking-tight">Edit post</h1>
        <p className="mt-1 text-sm/6 text-muted-foreground">
          If you change this post somewhere else while editing, saving here stops instead of
          overwriting it.
        </p>
      </header>

      <form
        className="grid gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          const formElement = event.currentTarget
          submitForm({
            submit: () => form.handleSubmit(),
            isValid: () => form.state.isValid,
            focusFirstInvalidField: () => {
              focusFirstInvalidField(formElement)
            },
          })
        }}
      >
        <form.AppForm>
          <form.Subscribe selector={(state) => state.isDirty}>
            {(isDirty) => (
              <UnsavedChangesGuard
                allowNavigationRef={allowNavigationRef}
                enabled={isDirty || preparingImages || isSubmitting}
              />
            )}
          </form.Subscribe>
          <FieldSet disabled={isSubmitting || deleting}>
            <FieldLegend>
              <FilePenLine aria-hidden="true" className="size-4 text-muted-foreground" />
              Content
            </FieldLegend>
            <FieldGroup>
              <form.AppField
                name="title"
                validators={{
                  onBlur: Schema.toStandardSchemaV1(titleSchema, {
                    parseOptions: { errors: "all" },
                  }),
                }}
              >
                {(field) => <field.TextField label="Title" maxLength={100} />}
              </form.AppField>
              {post.type === "text" ? (
                <form.AppField
                  name="textContent"
                  validators={{
                    onBlur: Schema.toStandardSchemaV1(textSchema, {
                      parseOptions: { errors: "all" },
                    }),
                  }}
                >
                  {(field) => (
                    <field.MarkdownField label="Text" maxLength={MAX_POST_MARKDOWN_LENGTH} />
                  )}
                </form.AppField>
              ) : null}
              {post.type === "images" ? (
                <form.AppField name="images">
                  {(field) => (
                    <ImagePostEditor
                      images={field.state.value}
                      disabled={isSubmitting || deleting}
                      preparing={preparingImages}
                      onPreparing={setPreparingImages}
                      onChange={field.handleChange}
                    />
                  )}
                </form.AppField>
              ) : null}
              <form.AppField
                name="tags"
                validators={{
                  onBlur: Schema.toStandardSchemaV1(tagsSchema, {
                    parseOptions: { errors: "all" },
                  }),
                }}
              >
                {(field) => (
                  <field.TagsField
                    label="Tags"
                    description="Add 1 to 5 tags. Press Enter, type a comma, or choose Add."
                  />
                )}
              </form.AppField>
              <form.AppField name="visibility">
                {(field) => (
                  <field.ChoiceField
                    label="Visibility"
                    description="Unlisted means anyone with the link can view it. It is not private."
                    options={[
                      { icon: Globe2, label: "Public", value: "public" },
                      { icon: Link2, label: "Unlisted", value: "unlisted" },
                    ]}
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </FieldSet>

          {uploadProgress ? (
            <Progress value={uploadProgress.progress}>
              <ProgressLabel>Uploading {uploadProgress.filename}</ProgressLabel>
              <ProgressValue />
            </Progress>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>Change not saved</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <FieldSeparator />
          <Field
            orientation="horizontal"
            className="flex-col items-stretch sm:flex-row sm:justify-between"
          >
            <Credenza>
              <CredenzaTrigger
                render={
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={isSubmitting || preparingImages || deleting}
                  />
                }
              >
                <Trash2 aria-hidden="true" data-icon="inline-start" />
                Delete post
              </CredenzaTrigger>
              <CredenzaContent>
                <CredenzaHeader>
                  <CredenzaTitle>Delete this post?</CredenzaTitle>
                  <CredenzaDescription>
                    Public access stops immediately. Images, video, comments, hearts, and tag links
                    are then removed through the cleanup queue.
                  </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaFooter>
                  <CredenzaClose render={<Button variant="outline" />} disabled={deleting}>
                    Keep post
                  </CredenzaClose>
                  <Button
                    variant="destructive"
                    disabled={deleting}
                    onClick={() => {
                      removePost({
                        post,
                        queryClient,
                        allowNavigation,
                        setError,
                        setDeleting,
                        openHome: () => navigate({ to: "/" }),
                      })
                    }}
                  >
                    {deleting ? (
                      <Spinner aria-hidden="true" data-icon="inline-start" />
                    ) : (
                      <Trash2 aria-hidden="true" data-icon="inline-start" />
                    )}
                    {deleting ? "Deleting…" : "Delete post"}
                  </Button>
                </CredenzaFooter>
              </CredenzaContent>
            </Credenza>
            <form.SubmitButton disabled={deleting || preparingImages}>
              <Save aria-hidden="true" data-icon="inline-start" />
              Save changes
            </form.SubmitButton>
          </Field>
        </form.AppForm>
      </form>
    </main>
  )
}
