"use client"

import { fileToAvatarDataUrl } from "@better-auth-ui/core"
import { useAuth, useSession, useUpdateUser } from "@better-auth-ui/react"
import { useAtomSet } from "@effect/atom-react"
import { Console, Effect } from "effect"
import { Trash2, Upload } from "lucide-react"
import { type ChangeEvent, useRef, useState } from "react"
import { toast } from "sonner"

import { UserAvatar } from "@/components/auth/user/user-avatar"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { authActionAtom, authCall } from "@/lib/auth/auth-action-atom"
import { cn } from "@/lib/utils"

export type ChangeAvatarProps = {
  className?: string
}

export function ChangeAvatar({ className }: ChangeAvatarProps) {
  const { authClient, localization, avatar } = useAuth()
  const { data: session } = useSession(authClient)

  const { mutate: updateUser, isPending: updatePending } = useUpdateUser(authClient)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  const isPending = updatePending || isUploading || isDeleting
  const startAuthAction = useAtomSet(authActionAtom)

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    e.target.value = ""

    setIsUploading(true)

    const { resize, upload } = avatar
    startAuthAction(
      Effect.gen(function* () {
        const resized =
          (resize
            ? yield* authCall(() => resize(file, avatar.size, avatar.extension))
            : undefined) || file

        const image =
          (upload ? yield* authCall(() => upload(resized)) : undefined) ||
          (yield* authCall(() => fileToAvatarDataUrl(resized)))

        updateUser(
          { image },
          {
            onSuccess: () => toast.success(localization.settings.avatarChangedSuccess),
          },
        )
      }).pipe(
        Effect.catchTag("AuthCallError", ({ cause }) =>
          Console.error("[Better Auth UI] Image operation failed", cause).pipe(
            Effect.andThen(
              Effect.sync(() => {
                toast.error(localization.errors.imageUploadFailed)
              }),
            ),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            setIsUploading(false)
          }),
        ),
      ),
    )
  }

  function handleDelete() {
    const currentImage = session?.user.image
    const deleteAvatar = avatar.delete

    updateUser(
      { image: null },
      {
        onSuccess: () => {
          startAuthAction(
            Effect.gen(function* () {
              if (currentImage) {
                setIsDeleting(true)
                yield* (
                  deleteAvatar ? authCall(() => deleteAvatar(currentImage)) : Effect.void
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      setIsDeleting(false)
                    }),
                  ),
                )
              }

              toast.success(localization.settings.avatarDeletedSuccess)
            }),
          )
        },
      },
    )
  }

  return (
    <Field className={className}>
      <FieldLabel>{localization.settings.avatar}</FieldLabel>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />

      <div className="flex items-center gap-4">
        <Button
          type="button"
          variant="ghost"
          className="h-auto w-auto rounded-full p-0"
          disabled={isPending}
          onClick={() => fileInputRef.current?.click()}
        >
          <UserAvatar className="size-12" isPending={isPending} />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
            disabled={!session || isPending}
          >
            {isPending && <Spinner />}

            {localization.settings.changeAvatar}
          </DropdownMenuTrigger>

          <DropdownMenuContent className="min-w-fit">
            <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
              <Upload className="text-muted-foreground" />

              {localization.settings.uploadAvatar}
            </DropdownMenuItem>

            <DropdownMenuItem
              variant="destructive"
              disabled={!session?.user.image}
              onClick={handleDelete}
            >
              <Trash2 />

              {localization.settings.deleteAvatar}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Field>
  )
}
