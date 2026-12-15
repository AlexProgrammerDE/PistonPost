import { Link, useNavigate } from "@tanstack/react-router"
import { Number } from "effect"
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  GalleryHorizontal,
  Images,
  LayoutGrid,
  Link2,
  MessageCircle,
  Pencil,
  TriangleAlert,
} from "lucide-react"
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react"

import { ButtonLink } from "@/components/ButtonLink"
import { DateTime } from "@/components/DateTime"
import { FeedPostActions } from "@/components/feed-post-actions"
import { LightboxLoadingFallback } from "@/components/LoadingStates"
import { MarkdownContent } from "@/components/MarkdownContent"
import { PostTextPreview } from "@/components/PostTextPreview"
import { PostVideoPlayer } from "@/components/PostVideoPlayer"
import { ResponsiveAvatarImage } from "@/components/ResponsiveAvatarImage"
import { ResponsiveMediaImage } from "@/components/ResponsiveMediaImage"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AspectRatio } from "@/components/ui/aspect-ratio"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { PublicPostRead } from "@/db/public-read-model"
import { avatarInitials } from "@/lib/avatar-initials"
import { isGalleryLayout, resolveGalleryLayout, type GalleryLayout } from "@/lib/gallery-layout"
import { loadNamedComponent } from "@/lib/lazy-named"
import { createMasonryLayout } from "@/lib/masonry-layout"
import { GALLERY_THUMBNAIL_WIDTHS } from "@/lib/media-image"
import { cn } from "@/lib/utils"
import {
  activateSharedViewTransition,
  activeSharedViewTransitionKind,
} from "@/lib/view-transitions"

const loadImageLightbox = loadNamedComponent(
  () => import("@/components/ImageLightbox"),
  (module) => module.ImageLightbox,
)

const ImageLightbox = lazy(loadImageLightbox)

function preloadImageLightbox() {
  void loadImageLightbox()
}

// On phones the feed card sits beside the author avatar column, so subtract it as well as the gutters.
const feedImageSizes = "(max-width: 639px) calc(100vw - 5rem), 45rem"
const feedPreviewImageSizes = "(max-width: 639px) calc((100vw - 5.25rem) / 2), 22.375rem"
const detailImageSizes = "(max-width: 639px) calc(100vw - 2rem), 61rem"
// Two columns on phones too, so a large image dump does not become one very long column.
const masonryImageSizes =
  "(max-width: 639px) calc((100vw - 2.5rem) / 2), (max-width: 1023px) calc((100vw - 3.5rem) / 2), 20rem"
const galleryThumbnailSizes = "(min-width: 640px) 6rem, 5rem"
const compactNumberFormat = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
})
const exactNumberFormat = new Intl.NumberFormat("en")

function PostViewCount({ count }: { readonly count: number }) {
  const exactCount = exactNumberFormat.format(count)
  const noun = count === 1 ? "view" : "views"

  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      title={`${exactCount} ${noun}`}
    >
      <Eye aria-hidden="true" className="size-3.5" />
      {compactNumberFormat.format(count)} {noun}
    </span>
  )
}

function PostImageCount({ count }: { readonly count: number }) {
  const noun = count === 1 ? "image" : "images"

  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Images aria-hidden="true" className="size-3.5" />
      {exactNumberFormat.format(count)} {noun}
    </span>
  )
}

function PostCommentCount({
  postId,
  count,
  onOpen,
}: {
  readonly postId: string
  readonly count: number
  readonly onOpen: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const noun = count === 1 ? "comment" : "comments"

  return (
    <Link
      to="/post/$postId"
      params={{ postId }}
      hash="discussion"
      onClick={onOpen}
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      <MessageCircle aria-hidden="true" className="size-3.5" />
      {exactNumberFormat.format(count)} {noun}
    </Link>
  )
}

function GalleryLayoutToggle({
  postId,
  layout,
  selectedImageIndex,
}: {
  readonly postId: string
  readonly layout: GalleryLayout
  readonly selectedImageIndex: number | undefined
}) {
  const navigate = useNavigate()

  function selectLayout(value: string) {
    if (!isGalleryLayout(value) || value === layout) return

    void navigate({
      to: "/post/$postId",
      params: { postId },
      search:
        value === "browser"
          ? { image: selectedImageIndex ?? 0, layout: value }
          : selectedImageIndex === undefined
            ? { layout: value }
            : { image: selectedImageIndex, layout: value },
      resetScroll: false,
    })
  }

  return (
    <ToggleGroup
      value={[layout]}
      onValueChange={(values) => {
        const value = values[0]
        if (value) selectLayout(value)
      }}
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Gallery layout"
    >
      <ToggleGroupItem value="masonry" aria-label="Masonry layout">
        <LayoutGrid aria-hidden="true" data-icon="inline-start" />
        Masonry
      </ToggleGroupItem>
      <ToggleGroupItem value="browser" aria-label="Image browser layout">
        <GalleryHorizontal aria-hidden="true" data-icon="inline-start" />
        Image browser
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

function PostDetailMetadata({
  post,
  galleryLayout,
  selectedImageIndex,
  onOpenPost,
  onOpenTag,
}: {
  readonly post: PublicPostRead
  readonly galleryLayout: GalleryLayout
  readonly selectedImageIndex: number | undefined
  readonly onOpenPost: (event: MouseEvent<HTMLAnchorElement>) => void
  readonly onOpenTag: (event: MouseEvent<HTMLAnchorElement>, tag: string) => void
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 border-t py-3",
        // Text posts have no media here, so the action row sits right below and its top rule closes
        // this row. SocialPanel drops its top margin for text posts to match.
        post.type !== "text" && "mb-5 border-b",
      )}
    >
      {post.tags.map((tag) => (
        <Badge
          key={tag.slug}
          variant="secondary"
          className="max-w-full min-w-0"
          title={`#${tag.name}`}
          render={
            <Link
              to="/tag/$tag"
              params={{ tag: tag.slug }}
              data-view-transition-active={activeSharedViewTransitionKind({
                kind: "tag",
                sourcePostId: post.id,
                tag: tag.slug,
              })}
              data-view-transition-part="tag-name"
              onClick={(event) => {
                onOpenTag(event, tag.slug)
              }}
            />
          }
        >
          <span className="min-w-0 truncate">#{tag.name}</span>
        </Badge>
      ))}
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-4 gap-y-2",
          post.tags.length > 0 ? "ml-auto justify-end" : undefined,
        )}
      >
        {post.type === "images" ? <PostImageCount count={post.media.length} /> : null}
        <PostViewCount count={post.viewCount} />
        <PostCommentCount postId={post.id} count={post.commentCount} onOpen={onOpenPost} />
        {post.type === "images" && post.media.length > 1 ? (
          <GalleryLayoutToggle
            postId={post.id}
            layout={galleryLayout}
            selectedImageIndex={selectedImageIndex}
          />
        ) : null}
      </div>
    </div>
  )
}

function PostMedia({
  post,
  detail,
  priority,
  selectedImageIndex,
  galleryLayout,
  onOpenPost,
}: {
  readonly post: PublicPostRead
  readonly detail: boolean
  readonly priority: boolean
  readonly selectedImageIndex: number | undefined
  readonly galleryLayout: GalleryLayout
  readonly onOpenPost: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  if (post.media.length === 0) {
    if (post.type === "text") return null
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Media unavailable</AlertTitle>
        <AlertDescription>This post has missing or unavailable media.</AlertDescription>
      </Alert>
    )
  }

  if (post.type === "video") {
    const video = post.media[0]
    if (!video) return null
    return (
      <AspectRatio
        ratio={16 / 9}
        data-view-transition-part="post-media-1"
        className="overflow-hidden bg-black"
      >
        <PostVideoPlayer
          detail={detail}
          duration={video.duration}
          mediaId={video.id}
          title={post.title}
        />
      </AspectRatio>
    )
  }

  return (
    <PostImageMedia
      post={post}
      detail={detail}
      priority={priority}
      selectedImageIndex={selectedImageIndex}
      galleryLayout={galleryLayout}
      onOpenPost={onOpenPost}
    />
  )
}

function PostImageMedia({
  post,
  detail,
  priority,
  selectedImageIndex,
  galleryLayout,
  onOpenPost,
}: {
  readonly post: PublicPostRead
  readonly detail: boolean
  readonly priority: boolean
  readonly selectedImageIndex: number | undefined
  readonly galleryLayout: GalleryLayout
  readonly onOpenPost: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  if (detail) {
    return (
      <DetailPostImageMedia
        post={post}
        selectedImageIndex={selectedImageIndex}
        galleryLayout={galleryLayout}
      />
    )
  }

  return <FeedPostImageMedia post={post} priority={priority} onOpenPost={onOpenPost} />
}

function FeedPostImageMedia({
  post,
  priority,
  onOpenPost,
}: {
  readonly post: PublicPostRead
  readonly priority: boolean
  readonly onOpenPost: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  if (post.media.length === 1) {
    const image = post.media[0]
    if (!image) return null

    return (
      <Link
        to="/post/$postId"
        params={{ postId: post.id }}
        data-view-transition-part="post-media-1"
        onClick={onOpenPost}
        className="block"
        aria-label={withAltText(`Open ${post.title}`, image.altText)}
      >
        <ResponsiveMediaImage
          image={image}
          variant="feed"
          sizes={feedImageSizes}
          alt={image.altText ?? ""}
          className="max-h-184 w-full bg-muted object-contain"
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : undefined}
        />
      </Link>
    )
  }

  const preview = post.media.slice(0, 4)
  const priorityImage = preview[0]
  const finalPreviewImage = preview.at(-1)
  const hiddenImageCount = post.media.length - preview.length
  // Three images would leave an empty cell in a 2x2 grid, so the first one fills the left column.
  const leadSpansRows = preview.length === 3

  // The images stay outside the link, so screen readers still reach each author's alt text and
  // the link name stays short. The link covers the preview so every image still opens the post.
  return (
    <div className="relative">
      <ul
        className="m-0 grid list-none grid-cols-2 gap-1 overflow-hidden bg-muted p-0"
        aria-label={imagePreviewLabel(preview.length, post.media.length)}
      >
        {preview.map((image, index) => {
          const spansRows = leadSpansRows && index === 0

          return (
            <li
              key={image.id}
              data-view-transition-part={`post-media-${String(index + 1)}`}
              className={cn("relative", spansRows && "row-span-2")}
            >
              <ResponsiveMediaImage
                image={image}
                variant="feed"
                sizes={feedPreviewImageSizes}
                alt={image.altText ?? ""}
                className={cn(
                  "w-full object-cover",
                  // Fill the two rows without letting a tall image stretch them.
                  spansRows ? "absolute inset-0 h-full" : "aspect-square",
                )}
                loading={priority && image.id === priorityImage?.id ? "eager" : "lazy"}
                fetchPriority={priority && image.id === priorityImage?.id ? "high" : undefined}
              />
              {hiddenImageCount > 0 && image.id === finalPreviewImage?.id ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 grid place-items-center bg-foreground/70 text-2xl font-bold text-background"
                >
                  +{hiddenImageCount}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      <Link
        to="/post/$postId"
        params={{ postId: post.id }}
        onClick={onOpenPost}
        className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={`Open ${post.title}, ${exactNumberFormat.format(post.media.length)} images`}
      />
    </div>
  )
}

function imagePreviewLabel(shown: number, total: number) {
  return shown === total
    ? `${exactNumberFormat.format(total)} images`
    : `First ${exactNumberFormat.format(shown)} of ${exactNumberFormat.format(total)} images`
}

function DetailPostImageMedia({
  post,
  selectedImageIndex,
  galleryLayout,
}: {
  readonly post: PublicPostRead
  readonly selectedImageIndex: number | undefined
  readonly galleryLayout: GalleryLayout
}) {
  const navigate = useNavigate()
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  function openLightbox(index: number) {
    setLightboxIndex(index)
  }

  function closeLightbox() {
    // Keep the image browser on the image the viewer last looked at in the lightbox.
    if (
      galleryLayout === "browser" &&
      lightboxIndex !== null &&
      lightboxIndex !== (selectedImageIndex ?? 0)
    ) {
      void navigate(browserImageNavigation(post.id, lightboxIndex))
    }
    setLightboxIndex(null)
  }

  function changeLightboxImage(index: number) {
    setLightboxIndex(index)
  }

  const lightboxViewer =
    lightboxIndex === null ? null : (
      <Suspense fallback={<LightboxLoadingFallback />}>
        <ImageLightbox
          images={post.media}
          title={post.title}
          index={lightboxIndex}
          onClose={closeLightbox}
          onIndexChange={changeLightboxImage}
        />
      </Suspense>
    )

  if (post.media.length === 1) {
    const image = post.media[0]
    if (!image) return null

    return (
      <>
        <button
          type="button"
          data-view-transition-part="post-media-1"
          className="block w-full cursor-zoom-in border-0 bg-muted p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label={`Expand ${image.altText ?? post.title}`}
          onPointerEnter={preloadImageLightbox}
          onFocus={preloadImageLightbox}
          onClick={() => {
            openLightbox(0)
          }}
        >
          <ResponsiveMediaImage
            image={image}
            variant="detail"
            sizes={detailImageSizes}
            alt={image.altText ?? ""}
            className="max-h-[85svh] w-full object-contain"
            loading="eager"
            fetchPriority="high"
          />
        </button>
        {lightboxViewer}
      </>
    )
  }

  return (
    <div className="grid gap-3">
      {galleryLayout === "masonry" ? (
        <MasonryGallery post={post} onOpen={openLightbox} />
      ) : (
        <ImageBrowser
          post={post}
          selectedImageIndex={selectedImageIndex ?? 0}
          onOpen={openLightbox}
        />
      )}
      {lightboxViewer}
    </div>
  )
}

function MasonryGallery({
  post,
  onOpen,
}: {
  readonly post: PublicPostRead
  readonly onOpen: (index: number) => void
}) {
  const layout = createMasonryLayout(post.media)
  const listStyle: CSSProperties & Record<`--masonry-${string}`, number | string> = {
    "--masonry-resolution": layout.rowsPerColumnWidth,
    "--masonry-gap-rows": layout.gapRows,
    // One row is a fixed fraction of the column width, so the precomputed row spans keep each
    // image at its own aspect ratio at every container width.
    "--masonry-row":
      "calc(100cqw / (var(--masonry-columns) * var(--masonry-resolution) + (var(--masonry-columns) - 1) * var(--masonry-gap-rows)))",
    "--masonry-gap": "calc(var(--masonry-row) * var(--masonry-gap-rows))",
  }

  return (
    <div className="@container">
      <ul
        className="m-0 -mb-(--masonry-gap) grid list-none grid-flow-row-dense auto-rows-(--masonry-row) grid-cols-[repeat(var(--masonry-columns),minmax(0,1fr))] gap-x-(--masonry-gap) p-0 [--masonry-columns:2] lg:[--masonry-columns:3]"
        style={listStyle}
        aria-label={`${post.title} image collection`}
      >
        {post.media.map((image, index) => {
          const tile = layout.tiles[index]
          const tileStyle: CSSProperties & Record<`--masonry-${string}`, number> = {
            "--masonry-column-2": tile?.columns[2] ?? 1,
            "--masonry-column-3": tile?.columns[3] ?? 1,
            "--masonry-span": tile?.rowSpan ?? 1,
          }

          return (
            <li
              key={image.id}
              // Each image starts in its precomputed column. Dense placement stacks it at the
              // top of that column, while the list keeps the post order for assistive technology.
              className="col-start-(--masonry-column-2) row-span-(--masonry-span) pb-(--masonry-gap) lg:col-start-(--masonry-column-3)"
              style={tileStyle}
            >
              <button
                type="button"
                data-view-transition-part={
                  index < 4 ? `post-media-${String(index + 1)}` : undefined
                }
                className="block size-full cursor-zoom-in border-0 bg-muted p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                aria-label={withAltText(
                  `Expand image ${String(index + 1)} of ${String(post.media.length)}`,
                  image.altText,
                )}
                onPointerEnter={preloadImageLightbox}
                onFocus={preloadImageLightbox}
                onClick={() => {
                  onOpen(index)
                }}
              >
                <ResponsiveMediaImage
                  image={image}
                  variant="feed"
                  sizes={masonryImageSizes}
                  alt={image.altText ?? ""}
                  // Row spans round each height to a whole row, so cover the last pixel or two.
                  className="size-full object-cover"
                  loading={index === 0 ? "eager" : "lazy"}
                  fetchPriority={index === 0 ? "high" : undefined}
                />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Stepping through images replaces the history entry and keeps the scroll position, so
// Back leaves the post and the controls stay where the viewer clicked them.
function browserImageNavigation(postId: string, index: number) {
  return {
    to: "/post/$postId",
    params: { postId },
    search: { image: index, layout: "browser" },
    replace: true,
    resetScroll: false,
  } as const
}

function ImageBrowser({
  post,
  selectedImageIndex,
  onOpen,
}: {
  readonly post: PublicPostRead
  readonly selectedImageIndex: number
  readonly onOpen: (index: number) => void
}) {
  const navigate = useNavigate()
  const selectedThumbnailRef = useRef<HTMLAnchorElement | null>(null)
  const previousButtonRef = useRef<HTMLButtonElement | null>(null)
  const nextButtonRef = useRef<HTMLButtonElement | null>(null)
  const focusAfterStepRef = useRef<{
    readonly index: number
    readonly button: HTMLButtonElement | null
  } | null>(null)
  const selectedIndex = Number.clamp(selectedImageIndex, {
    minimum: 0,
    maximum: post.media.length - 1,
  })
  const selectedImage = post.media[selectedIndex] ?? post.media[0]

  useEffect(() => {
    const selectedThumbnail = selectedThumbnailRef.current
    if (!selectedThumbnail || selectedThumbnail.dataset["imageIndex"] !== String(selectedIndex))
      return
    const thumbnailStrip = selectedThumbnail.parentElement
    if (!thumbnailStrip) return

    const centeredPosition =
      selectedThumbnail.offsetLeft -
      (thumbnailStrip.clientWidth - selectedThumbnail.clientWidth) / 2
    thumbnailStrip.scrollTo({
      left: Math.max(0, centeredPosition),
      behavior: globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    })
  }, [selectedIndex])

  // The step button disables itself at either end of the collection. Move focus to the
  // opposite button so keyboard users do not lose their place.
  useEffect(() => {
    const target = focusAfterStepRef.current
    if (target?.index !== selectedIndex) return
    focusAfterStepRef.current = null
    target.button?.focus()
  }, [selectedIndex])

  if (!selectedImage) return null

  function stepImage(index: number) {
    if (index === 0) focusAfterStepRef.current = { index, button: nextButtonRef.current }
    if (index === post.media.length - 1) {
      focusAfterStepRef.current = { index, button: previousButtonRef.current }
    }
    void navigate(browserImageNavigation(post.id, index))
  }

  return (
    <div role="group" className="grid gap-3" aria-label={`${post.title} image collection`}>
      <ButtonGroup className="w-full" aria-label="Browse images">
        <Button
          ref={previousButtonRef}
          type="button"
          variant="outline"
          size="sm"
          className="flex-1 sm:flex-none"
          disabled={selectedIndex === 0}
          onClick={() => {
            stepImage(selectedIndex - 1)
          }}
        >
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          <span className="max-sm:sr-only">Previous</span>
        </Button>
        <ButtonGroupText
          className="flex-1 justify-center whitespace-nowrap tabular-nums"
          aria-live="polite"
        >
          Image {selectedIndex + 1} of {post.media.length}
        </ButtonGroupText>
        <Button
          ref={nextButtonRef}
          type="button"
          variant="outline"
          size="sm"
          className="flex-1 sm:flex-none"
          disabled={selectedIndex === post.media.length - 1}
          onClick={() => {
            stepImage(selectedIndex + 1)
          }}
        >
          <span className="max-sm:sr-only">Next</span>
          <ArrowRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      </ButtonGroup>
      <button
        type="button"
        data-view-transition-gallery="focus"
        data-view-transition-part={
          selectedIndex < 4 ? `post-media-${String(selectedIndex + 1)}` : undefined
        }
        className="block w-full cursor-zoom-in border-0 bg-muted p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        aria-label={withAltText(
          `Expand image ${String(selectedIndex + 1)} of ${String(post.media.length)}`,
          selectedImage.altText,
        )}
        onPointerEnter={preloadImageLightbox}
        onFocus={preloadImageLightbox}
        onClick={() => {
          onOpen(selectedIndex)
        }}
      >
        <ResponsiveMediaImage
          image={selectedImage}
          variant="detail"
          sizes={detailImageSizes}
          alt={selectedImage.altText ?? ""}
          className="max-h-[85svh] w-full object-contain"
          loading="eager"
          fetchPriority="high"
        />
      </button>
      <nav className="relative flex gap-2 overflow-x-auto pb-2" aria-label="Choose an image">
        {post.media.map((image, index) => (
          <Link
            key={image.id}
            ref={index === selectedIndex ? selectedThumbnailRef : undefined}
            data-image-index={index}
            {...browserImageNavigation(post.id, index)}
            aria-label={withAltText(
              `Show image ${String(index + 1)} of ${String(post.media.length)}`,
              image.altText,
            )}
            aria-current={index === selectedIndex ? "true" : undefined}
            className="shrink-0 border-2 border-transparent outline-none hover:border-muted-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-[current]:border-primary"
          >
            <ResponsiveMediaImage
              image={image}
              variant="feed"
              sizes={galleryThumbnailSizes}
              widths={GALLERY_THUMBNAIL_WIDTHS}
              alt=""
              className="size-20 object-cover sm:size-24"
              loading="lazy"
            />
          </Link>
        ))}
      </nav>
    </div>
  )
}

function findTransitionPost(event: MouseEvent<HTMLAnchorElement>) {
  return event.currentTarget.closest("[data-view-transition-post]")
}

/**
 * An image control's own label replaces the image's alt text for screen readers, so add the
 * description the author wrote to the label.
 */
function withAltText(label: string, altText: string | null | undefined) {
  const description = altText?.trim()
  return description ? `${label}: ${description}` : label
}

export function PostAuthorAvatar({
  post,
  className,
  displaySize = "large",
  sizes = "2.5rem",
  tabIndex,
  "aria-hidden": ariaHidden,
}: {
  readonly post: PublicPostRead
  readonly className?: string
  readonly displaySize?: "large" | "responsive"
  readonly sizes?: string
  /** Set to -1 with aria-hidden when another link in the post already opens the profile. */
  readonly tabIndex?: number
  readonly "aria-hidden"?: boolean
}) {
  const initials = avatarInitials(post.author.name)

  function openProfile(event: MouseEvent<HTMLAnchorElement>) {
    activateSharedViewTransition(
      event,
      {
        kind: "profile",
        sourcePostId: post.id,
        username: post.author.username,
      },
      findTransitionPost(event),
    )
  }

  return (
    <Link
      to="/user/$username"
      params={{ username: post.author.normalizedUsername }}
      aria-label={`View ${post.author.name}'s profile`}
      tabIndex={tabIndex}
      aria-hidden={ariaHidden}
      onClick={openProfile}
      className={cn(
        "rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      <Avatar
        size={displaySize === "large" ? "lg" : "default"}
        data-view-transition-part="profile-avatar"
        className={displaySize === "responsive" ? "sm:size-10" : undefined}
      >
        {post.author.image && (
          <ResponsiveAvatarImage src={post.author.image} sizes={sizes} alt="" />
        )}
        <AvatarFallback className="text-foreground">{initials}</AvatarFallback>
      </Avatar>
    </Link>
  )
}

export function PostView({
  post,
  detail = false,
  priority = false,
  selectedImageIndex,
  galleryLayout,
  authorAvatar,
  showAuthor = true,
  canEdit = false,
  className,
}: {
  readonly post: PublicPostRead
  readonly detail?: boolean
  readonly priority?: boolean
  readonly selectedImageIndex?: number | undefined
  readonly galleryLayout?: GalleryLayout | undefined
  readonly authorAvatar?: ReactNode
  /** Feed cards on a profile page leave out the author, since the page header already names them. */
  readonly showAuthor?: boolean
  readonly canEdit?: boolean
  readonly className?: string
}) {
  const resolvedGalleryLayout = resolveGalleryLayout(galleryLayout, selectedImageIndex)
  const activePostTransition = activeSharedViewTransitionKind({
    kind: "post",
    postId: post.id,
  })
  const activeProfileTransition = activeSharedViewTransitionKind({
    kind: "profile",
    sourcePostId: post.id,
    username: post.author.username,
  })
  const activeArticleTransition = activePostTransition ?? activeProfileTransition

  function openPost(event: MouseEvent<HTMLAnchorElement>) {
    activateSharedViewTransition(
      event,
      { kind: "post", postId: post.id },
      findTransitionPost(event),
    )
  }

  function openProfile(event: MouseEvent<HTMLAnchorElement>) {
    activateSharedViewTransition(
      event,
      {
        kind: "profile",
        sourcePostId: post.id,
        username: post.author.username,
      },
      findTransitionPost(event),
    )
  }

  function openTag(event: MouseEvent<HTMLAnchorElement>, tag: string) {
    activateSharedViewTransition(event, { kind: "tag", sourcePostId: post.id, tag })
  }

  return (
    <article
      data-view-transition-post={post.id}
      data-view-transition-active={activeArticleTransition}
      className={cn(
        "min-w-0 wrap-anywhere",
        detail ? "mx-auto max-w-5xl" : "border-b pb-10",
        className,
      )}
    >
      {detail ? (
        <header className="mb-4 flex items-center gap-3">
          {authorAvatar === undefined ? <PostAuthorAvatar post={post} /> : authorAvatar}
          <div className="min-w-0 flex-1">
            <Link
              to="/user/$username"
              params={{ username: post.author.normalizedUsername }}
              dir="auto"
              data-view-transition-part="profile-name"
              onClick={openProfile}
              className="block truncate text-sm font-semibold hover:underline"
            >
              {post.author.name}
            </Link>
            <p className="truncate text-xs text-muted-foreground">
              @{post.author.username} ·{" "}
              <DateTime value={post.publishedAt} presentation="absolute" />
            </p>
          </div>
          {post.visibility === "unlisted" ? (
            <Badge variant="outline">
              <Link2 aria-hidden="true" data-icon="inline-start" />
              Unlisted
            </Badge>
          ) : null}
          {canEdit ? (
            <ButtonLink
              variant="outline"
              size="sm"
              render={<Link to="/post/$postId/edit" params={{ postId: post.id }} />}
            >
              <Pencil aria-hidden="true" data-icon="inline-start" />
              Edit
            </ButtonLink>
          ) : null}
        </header>
      ) : (
        <header className="mb-1.5 flex min-h-6 min-w-0 items-center gap-1.5 text-sm">
          {showAuthor ? (
            <>
              <Link
                to="/user/$username"
                params={{ username: post.author.normalizedUsername }}
                dir="auto"
                data-view-transition-part="profile-name"
                onClick={openProfile}
                className="min-w-0 shrink truncate font-semibold hover:underline"
              >
                {post.author.name}
              </Link>
              <span className="min-w-0 shrink-2 truncate text-muted-foreground">
                {`@${post.author.username}`}
              </span>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
            </>
          ) : null}
          <DateTime
            value={post.publishedAt}
            presentation="relative"
            className="shrink-0 text-muted-foreground"
          />
          {post.visibility === "unlisted" ? (
            <Badge variant="outline" className="ml-auto shrink-0">
              <Link2 aria-hidden="true" data-icon="inline-start" />
              Unlisted
            </Badge>
          ) : null}
        </header>
      )}

      <div className={cn("flex flex-col", detail ? "mb-4 gap-3" : "mb-3 gap-1.5")}>
        {detail ? (
          <h1
            dir="auto"
            data-view-transition-part="post-title"
            className="overflow-hidden font-heading text-3xl font-bold tracking-tight text-balance sm:text-5xl"
          >
            {post.title}
          </h1>
        ) : (
          <h2
            dir="auto"
            data-view-transition-part="post-title"
            className="overflow-hidden font-heading text-xl/snug font-bold tracking-tight text-balance"
          >
            <Link
              to="/post/$postId"
              params={{ postId: post.id }}
              onClick={openPost}
              className="hover:underline"
            >
              {post.title}
            </Link>
          </h2>
        )}
        {post.textContent ? (
          <div data-view-transition-part="post-copy">
            {detail ? (
              <MarkdownContent postId={post.id} className="typeset-post max-w-3xl">
                {post.textContent}
              </MarkdownContent>
            ) : (
              <PostTextPreview postId={post.id} markdown={post.textContent} onOpen={openPost} />
            )}
          </div>
        ) : null}
      </div>

      {detail ? (
        <PostDetailMetadata
          post={post}
          galleryLayout={resolvedGalleryLayout}
          selectedImageIndex={selectedImageIndex}
          onOpenPost={openPost}
          onOpenTag={openTag}
        />
      ) : null}
      {detail ? (
        <span id={`post-engagement-start-${post.id}`} className="block h-px" aria-hidden="true" />
      ) : null}

      <PostMedia
        post={post}
        detail={detail}
        priority={priority}
        selectedImageIndex={selectedImageIndex}
        galleryLayout={resolvedGalleryLayout}
        onOpenPost={openPost}
      />

      {!detail ? (
        <footer className="mt-3 flex flex-col gap-1">
          {post.tags.length > 0 ? (
            <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Tags">
              {post.tags.map((tag) => (
                <li key={tag.slug} className="max-w-full min-w-0">
                  <Badge
                    variant="secondary"
                    className="max-w-full min-w-0"
                    title={`#${tag.name}`}
                    render={
                      <Link
                        to="/tag/$tag"
                        params={{ tag: tag.slug }}
                        data-view-transition-active={activeSharedViewTransitionKind({
                          kind: "tag",
                          sourcePostId: post.id,
                          tag: tag.slug,
                        })}
                        data-view-transition-part="tag-name"
                        onClick={(event) => {
                          openTag(event, tag.slug)
                        }}
                      />
                    }
                  >
                    <span className="min-w-0 truncate">#{tag.name}</span>
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
          {/* Line the first icon up with the text above instead of its button padding. */}
          <div
            role="group"
            aria-label={`Actions for ${post.title}`}
            className="-ms-2.5 flex flex-wrap items-center gap-1 sm:-ms-2"
          >
            <FeedPostActions
              postId={post.id}
              postTitle={post.title}
              heartCount={post.heartCount}
              commentCount={post.commentCount}
              onOpenPost={openPost}
              canEdit={canEdit}
            />
          </div>
        </footer>
      ) : null}
    </article>
  )
}
