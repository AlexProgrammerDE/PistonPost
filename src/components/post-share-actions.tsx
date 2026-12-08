"use client"

import { Number } from "effect"
import { Check, Copy, Link2, Share2 } from "lucide-react"
import { type ComponentProps, type ReactElement, useEffect, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useNativeSharing } from "@/hooks/use-native-sharing"
import { createPostShareLinks } from "@/lib/post-share-links"
import { shareNatively } from "@/lib/pwa/native-share"
import { cn } from "@/lib/utils"

const COPY_CONFIRMATION_DURATION_MS = 2000

async function copyToClipboard(value: string, failureMessage = "The link could not be copied.") {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    toast.error(failureMessage)
    return false
  }
}

async function copyFromMenu(value: string, successMessage: string, failureMessage: string) {
  if (await copyToClipboard(value, failureMessage)) toast.success(successMessage)
}

export function PostShareActions({
  postId,
  imageCount,
  variant = "outline",
}: {
  readonly postId: string
  readonly imageCount: number
  readonly variant?: ComponentProps<typeof Button>["variant"]
}) {
  if (imageCount <= 1) {
    return <PostLinkActions postId={postId} variant={variant} />
  }

  function shareLinks() {
    return createPostShareLinks(postId, imageCount, globalThis.location.origin)
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant={variant} size="sm" />}>
        <Link2 aria-hidden="true" data-icon="inline-start" />
        Share
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <NativeShareMenuItem postId={postId} />
          <DropdownMenuItem
            onClick={() =>
              void copyFromMenu(
                shareLinks().postUrl,
                "Post link copied.",
                "The link could not be copied.",
              )
            }
          >
            <Link2 aria-hidden="true" />
            Copy post link
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              void copyFromMenu(
                shareLinks().imageUrls.join("\n"),
                `${imageCount} image links copied.`,
                "The image links could not be copied.",
              )
            }
          >
            <Copy aria-hidden="true" />
            Copy image links
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

async function sharePost(postId: string) {
  try {
    await shareNatively({
      url: createPostShareLinks(postId, 0, globalThis.location.origin).postUrl,
    })
  } catch {
    toast.error("The post could not be shared. Copy the link instead.")
  }
}

function NativeShareMenuItem({ postId }: { postId: string }) {
  const supported = useNativeSharing()
  return supported ? (
    <DropdownMenuItem onClick={() => void sharePost(postId)}>
      <Share2 aria-hidden="true" />
      Share to another app
    </DropdownMenuItem>
  ) : null
}

/** Shows only the icon, with the label in a tooltip and in the accessible name. */
function IconOnlyTooltip({
  iconOnly,
  label,
  children,
}: {
  readonly iconOnly: boolean
  readonly label: string
  readonly children: ReactElement
}) {
  if (!iconOnly) return children
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function PostLinkActions(props: ComponentProps<typeof CopyPostLinkButton>) {
  const supported = useNativeSharing()
  const iconOnly = props.iconOnly ?? false
  return (
    <div className="inline-flex items-center gap-1">
      {supported && (
        <IconOnlyTooltip iconOnly={iconOnly} label="Share">
          <Button
            type="button"
            variant={props.variant ?? "ghost"}
            size="sm"
            className={props.className}
            onClick={() => void sharePost(props.postId)}
          >
            <Share2 aria-hidden="true" data-icon={iconOnly ? undefined : "inline-start"} />
            <span className={cn(iconOnly && "sr-only")}>Share</span>
          </Button>
        </IconOnlyTooltip>
      )}
      <CopyPostLinkButton {...props} />
    </div>
  )
}

function CopyPostLinkButton({
  postId,
  className,
  iconOnly = false,
  variant = "ghost",
}: {
  readonly postId: string
  readonly className?: string
  readonly iconOnly?: boolean
  readonly variant?: ComponentProps<typeof Button>["variant"]
}) {
  const [copyConfirmationVersion, setCopyConfirmationVersion] = useState(0)
  const copied = copyConfirmationVersion > 0

  useEffect(() => {
    if (copyConfirmationVersion === 0) return undefined

    const timeout = globalThis.setTimeout(() => {
      setCopyConfirmationVersion(0)
    }, COPY_CONFIRMATION_DURATION_MS)
    return () => {
      globalThis.clearTimeout(timeout)
    }
  }, [copyConfirmationVersion])

  async function copyPostLink() {
    const postUrl = createPostShareLinks(postId, 0, globalThis.location.origin).postUrl
    if (await copyToClipboard(postUrl)) {
      setCopyConfirmationVersion(Number.increment)
    }
  }

  return (
    <>
      <IconOnlyTooltip iconOnly={iconOnly} label={copied ? "Link copied" : "Copy link"}>
        <Button
          type="button"
          variant={variant}
          size="sm"
          className={cn("rounded-md", className)}
          data-copied={copied ? "true" : undefined}
          onClick={() => void copyPostLink()}
        >
          {copied ? (
            <Check aria-hidden="true" data-icon={iconOnly ? undefined : "inline-start"} />
          ) : (
            <Link2 aria-hidden="true" data-icon={iconOnly ? undefined : "inline-start"} />
          )}
          <span className={cn(iconOnly && "sr-only")}>Copy link</span>
        </Button>
      </IconOnlyTooltip>
      <span className="sr-only" role="status">
        {copied ? "Link copied." : ""}
      </span>
    </>
  )
}
