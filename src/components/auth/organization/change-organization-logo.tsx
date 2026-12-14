"use client"

import { fileToBase64 } from "@better-auth-ui/core"
import type { OrganizationAuthClient } from "@better-auth-ui/core/plugins/organization"
import { useAuth, useAuthPlugin } from "@better-auth-ui/react"
import {
  useActiveOrganization,
  useHasPermission,
  useUpdateOrganization,
} from "@better-auth-ui/react/plugins/organization"
import { useAtomSet } from "@effect/atom-react"
import { Console, Effect } from "effect"
import { Trash2, Upload } from "lucide-react"
import { type ChangeEvent, useRef, useState } from "react"
import { toast } from "sonner"

import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { authActionAtom, authCall } from "@/lib/auth/auth-action-atom"
import { organizationPlugin } from "@/lib/auth/organization-plugin"
import { cn } from "@/lib/utils"

import { OrganizationLogo } from "./organization-logo"

export type ChangeOrganizationLogoProps = {
  className?: string
}

export function ChangeOrganizationLogo({ className }: ChangeOrganizationLogoProps) {
  const { authClient, localization } = useAuth<OrganizationAuthClient>()
  const { logo, localization: organizationLocalization } = useAuthPlugin(organizationPlugin)

  const { data: activeOrganization, isPending: activeOrganizationPending } =
    useActiveOrganization(authClient)
  const canUpdate = useHasPermission(authClient, {
    permissions: { organization: ["update"] },
  })

  const { mutate: updateOrganization, isPending: updatePending } = useUpdateOrganization(authClient)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  const isPending = updatePending || isUploading || isDeleting

  const runAuthAction = useAtomSet(authActionAtom)

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !activeOrganization || !canUpdate.data?.success) return

    e.target.value = ""

    setIsUploading(true)

    runAuthAction(
      Effect.gen(function* () {
        // The optional hooks resolve to undefined when they are not configured.
        const resized =
          (yield* authCall(() =>
            Promise.resolve(logo.resize?.(file, logo.size, logo.extension)),
          )) || file

        const image =
          (yield* authCall(() => Promise.resolve(logo.upload?.(resized)))) ||
          (yield* authCall(() => fileToBase64(resized)))

        updateOrganization(
          { data: { logo: image } },
          {
            onSuccess: () => toast.success(organizationLocalization.logoChangedSuccess),
            onSettled: () => setIsUploading(false),
          },
        )
      }).pipe(
        Effect.catchTag("AuthCallError", ({ cause }) =>
          Effect.sync(() => {
            setIsUploading(false)
          }).pipe(
            Effect.andThen(Console.error("[Better Auth UI] Image operation failed", cause)),
            Effect.andThen(
              Effect.sync(() => {
                toast.error(localization.errors.imageUploadFailed)
              }),
            ),
          ),
        ),
      ),
    )
  }

  function handleDelete() {
    if (!canUpdate.data?.success) return
    const currentLogo = activeOrganization?.logo

    updateOrganization(
      { data: { logo: "" } },
      {
        onSuccess: () => {
          if (!currentLogo) {
            toast.success(organizationLocalization.logoDeletedSuccess)
            return
          }

          setIsDeleting(true)
          runAuthAction(
            authCall(() => Promise.resolve(logo.delete?.(currentLogo))).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  toast.success(organizationLocalization.logoDeletedSuccess)
                }),
              ),
              Effect.catchTag("AuthCallError", ({ cause }) =>
                Console.error("[Better Auth UI] Image operation failed", cause).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      toast.error(localization.errors.imageDeleteFailed)
                    }),
                  ),
                ),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  setIsDeleting(false)
                }),
              ),
            ),
          )
        },
      },
    )
  }

  if (!logo.enabled) {
    return null
  }

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <Label aria-disabled={!activeOrganization}>{organizationLocalization.logo}</Label>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />

      <div className="flex items-center gap-4">
        {canUpdate.data?.success ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-auto w-auto rounded-full p-0"
            disabled={!activeOrganization || isPending}
            onClick={() => fileInputRef.current?.click()}
          >
            <OrganizationLogo
              size="lg"
              isPending={activeOrganizationPending}
              organization={activeOrganization}
            />
          </Button>
        ) : (
          <OrganizationLogo
            size="lg"
            isPending={activeOrganizationPending}
            organization={activeOrganization}
          />
        )}

        {(canUpdate.isPending || canUpdate.data?.success) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(buttonVariants({ size: "sm", variant: "secondary" }))}
              disabled={!activeOrganization || isPending || canUpdate.isPending}
            >
              {isPending && <Spinner />}

              {organizationLocalization.changeLogo}
            </DropdownMenuTrigger>

            <DropdownMenuContent align="start" className="min-w-fit">
              <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
                <Upload className="text-muted-foreground" />

                {organizationLocalization.uploadLogo}
              </DropdownMenuItem>

              <DropdownMenuItem
                disabled={!activeOrganization?.logo}
                onClick={handleDelete}
                variant="destructive"
              >
                <Trash2 />

                {organizationLocalization.deleteLogo}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}
