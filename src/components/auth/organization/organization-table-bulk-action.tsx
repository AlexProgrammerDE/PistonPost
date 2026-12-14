"use client"

import { useAtomSet } from "@effect/atom-react"
import { Effect } from "effect"
import { Trash2 } from "lucide-react"
import { useState } from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { authActionAtom } from "@/lib/auth/auth-action-atom"

export function OrganizationTableBulkAction({
  actionLabel,
  cancelLabel,
  count,
  description,
  disabled,
  isPending,
  onConfirm,
  selectedLabel,
}: {
  actionLabel: string
  cancelLabel: string
  count: number
  description: string
  disabled?: boolean
  isPending: boolean
  /** Runs the bulk action. The dialog closes when it succeeds. */
  onConfirm: Effect.Effect<void>
  selectedLabel: string
}) {
  const [open, setOpen] = useState(false)
  const runAuthAction = useAtomSet(authActionAtom)

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground tabular-nums">
        {selectedLabel.replace("{{count}}", String(count))}
      </span>
      <AlertDialog open={open} onOpenChange={(nextOpen) => !isPending && setOpen(nextOpen)}>
        <AlertDialogTrigger
          className={buttonVariants({ size: "sm", variant: "destructive" })}
          disabled={disabled || count === 0}
        >
          <Trash2 data-icon="inline-start" />
          {actionLabel}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia>
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle>{actionLabel}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>{cancelLabel}</AlertDialogCancel>
            <Button
              disabled={isPending}
              onClick={() => {
                runAuthAction(
                  onConfirm.pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        setOpen(false)
                      }),
                    ),
                  ),
                )
              }}
              variant="destructive"
            >
              {isPending && <Spinner data-icon="inline-start" />}
              {actionLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
