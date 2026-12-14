"use client"

import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Check, Copy, Link2, Share2 } from "lucide-react"
import { type ComponentProps, type ReactElement, type ReactNode, useId } from "react"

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
import { copyPostLinkAtom, copyShareLinksAtom, sharePostLinkAtom } from "@/lib/post-share-atoms"
import { createPostShareLinks } from "@/lib/post-share-links"
import { cn } from "@/lib/utils"

function postUrl(postId: string) {
  return createPostShareLinks(postId, 0, globalThis.location.origin).postUrl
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
          <CopyLinksMenuItem
            links={() => shareLinks().postUrl}
            successMessage="Post link copied."
            failureMessage="The link could not be copied."
          >
            <Link2 aria-hidden="true" />
            Copy post link
          </CopyLinksMenuItem>
          <CopyLinksMenuItem
            links={() => shareLinks().imageUrls.join("\n")}
            successMessage={`${imageCount} image links copied.`}
            failureMessage="The image links could not be copied."
          >
            <Copy aria-hidden="true" />
            Copy image links
          </CopyLinksMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CopyLinksMenuItem({
  links,
  successMessage,
  failureMessage,
  children,
}: {
  readonly links: () => string
  readonly successMessage: string
  readonly failureMessage: string
  readonly children: ReactNode
}) {
  const copyLinks = useAtomSet(copyShareLinksAtom)
  return (
    <DropdownMenuItem
      onClick={() => {
        copyLinks({ value: links(), successMessage, failureMessage })
      }}
    >
      {children}
    </DropdownMenuItem>
  )
}

function NativeShareMenuItem({ postId }: { postId: string }) {
  const supported = useNativeSharing()
  const sharePost = useAtomSet(sharePostLinkAtom)
  return supported ? (
    <DropdownMenuItem
      onClick={() => {
        sharePost(postUrl(postId))
      }}
    >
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
  const sharePost = useAtomSet(sharePostLinkAtom)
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
            onClick={() => {
              sharePost(postUrl(props.postId))
            }}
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
  const copyAtom = copyPostLinkAtom(useId())
  const copyResult = useAtomValue(copyAtom)
  const copyPostLink = useAtomSet(copyAtom)
  const copied = AsyncResult.isSuccess(copyResult) && copyResult.value

  return (
    <>
      <IconOnlyTooltip iconOnly={iconOnly} label={copied ? "Link copied" : "Copy link"}>
        <Button
          type="button"
          variant={variant}
          size="sm"
          className={cn("rounded-md", className)}
          data-copied={copied ? "true" : undefined}
          onClick={() => {
            copyPostLink(postUrl(postId))
          }}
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
