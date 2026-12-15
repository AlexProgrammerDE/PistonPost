import { useAtomSet } from "@effect/atom-react"
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query"
import {
  Link,
  createFileRoute,
  notFound,
  useHydrated,
  useNavigate,
  useRouter,
} from "@tanstack/react-router"
import { Schema, Effect, Option, Result } from "effect"
import { Atom } from "effect/reactivity"
import { Search } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { AdminLoadError, AdminPage, AdminPageHeader } from "@/components/AdminPage"
import { CharacterCount } from "@/components/CharacterCount"
import { DateTime } from "@/components/DateTime"
import { AdminTableSkeleton } from "@/components/LoadingStates"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import {
  Credenza,
  CredenzaBody,
  CredenzaClose,
  CredenzaContent,
  CredenzaDescription,
  CredenzaFooter,
  CredenzaHeader,
  CredenzaTitle,
  CredenzaTrigger,
} from "@/components/ui/credenza"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { adminActionAtom, adminActionMessage, adminSearchDelayAtom } from "@/lib/admin-action-atoms"
import { adminTableSections, getAdminSection, type AdminSection } from "@/lib/admin-sections"
import { adminRowsQueryOptions } from "@/lib/queries/admin"
import { renderNotFound, runRouteEffect, startQuery } from "@/lib/route-effect"
import {
  DataTable,
  createAppColumnHelper,
  parseCursorTrail,
  popCursorTrail,
  pushCursorTrail,
  type DataTableUrlState,
} from "@/lib/table/app-table"
import { resolveContentReport } from "@/server/reports"
import type { getAdminRows } from "@/server/tables"
import { cleanupAdminMedia, moderateEntity, retryAdminJob } from "@/server/tables"

const sectionSchema = Schema.Literals(adminTableSections.map((section) => section.value))
const MIN_MODERATION_REASON_LENGTH = 3
const MAX_MODERATION_REASON_LENGTH = 500
const searchSchema = Schema.Struct({
  q: Schema.String.pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some(""))),
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
  sort: Schema.String.pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some("createdAt"))),
    Schema.withDecodingDefaultType(Effect.sync(() => "createdAt" as const)),
  ),
  direction: Schema.Literals(["asc", "desc"]).pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some("desc"))),
    Schema.withDecodingDefaultType(Effect.sync(() => "desc" as const)),
  ),
  cursor: Schema.String.pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some(""))),
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
  trail: Schema.String.pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some(""))),
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
  hidden: Schema.String.pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some(""))),
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
})
/** Waits for a pause in typing so each keystroke does not run a server query. */

type AdminRow = Awaited<ReturnType<typeof getAdminRows>>["rows"][number]
const column = createAppColumnHelper<AdminRow>()

function humanizeStatus(value: string | null) {
  if (!value) return "None"
  return value
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

function ConfirmationAction({
  label,
  title,
  description,
  destructive = false,
  disabled = false,
  onConfirm,
}: {
  label: string
  title: string
  description: string
  destructive?: boolean
  disabled?: boolean
  onConfirm: () => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <Credenza open={open} onOpenChange={setOpen}>
      <CredenzaTrigger
        render={
          <Button variant={destructive ? "destructive" : "outline"} size="sm" disabled={disabled} />
        }
      >
        {label}
      </CredenzaTrigger>
      <CredenzaContent>
        <CredenzaHeader>
          <CredenzaTitle>{title}</CredenzaTitle>
          <CredenzaDescription>{description}</CredenzaDescription>
        </CredenzaHeader>
        <CredenzaFooter>
          <CredenzaClose render={<Button variant="outline" />}>Cancel</CredenzaClose>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              onConfirm()
            }}
          >
            {label}
          </Button>
        </CredenzaFooter>
      </CredenzaContent>
    </Credenza>
  )
}

function ModerationAction({ row, section }: { row: AdminRow; section: "posts" | "comments" }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState("")
  const router = useRouter()
  const action = row.status === "moderated" ? "restore" : "hide"
  const target = section === "posts" ? "post" : "comment"
  const runAction = useAtomSet(adminActionAtom, { mode: "promise" })
  const mutation = useMutation({
    mutationFn: () =>
      runAction({
        run: () => moderateEntity({ data: { target, id: row.id, action, reason } }),
        onDone: () => {
          toast.success(
            action === "hide"
              ? `${humanizeStatus(target)} hidden`
              : `${humanizeStatus(target)} restored`,
          )
          setOpen(false)
          setReason("")
        },
        router,
      }),
    onError: () => toast.error(`The ${target} could not be updated.`),
  })
  return (
    <Credenza open={open} onOpenChange={setOpen}>
      <CredenzaTrigger render={<Button variant="outline" size="sm" />}>
        {action === "hide" ? "Hide" : "Restore"}
      </CredenzaTrigger>
      <CredenzaContent>
        <CredenzaHeader>
          <CredenzaTitle>
            {action === "hide" ? `Hide this ${target}?` : `Restore this ${target}?`}
          </CredenzaTitle>
          <CredenzaDescription>
            {action === "hide"
              ? `The ${target} will stop appearing to other users.`
              : `The ${target} will become visible again.`}
          </CredenzaDescription>
        </CredenzaHeader>
        <CredenzaBody>
          <figure className="flex flex-col gap-1 border-l-2 pl-3 text-sm">
            <blockquote className="max-h-40 overflow-y-auto wrap-break-word whitespace-pre-wrap">
              {row.primary}
            </blockquote>
            <figcaption className="text-muted-foreground">{row.secondary}</figcaption>
          </figure>
          <Field>
            <FieldLabel htmlFor={`moderation-reason-${row.id}`}>Reason</FieldLabel>
            <InputGroup>
              <InputGroupTextarea
                id={`moderation-reason-${row.id}`}
                name="reason"
                value={reason}
                maxLength={MAX_MODERATION_REASON_LENGTH}
                autoComplete="off"
                placeholder="Explain the decision…"
                className="resize-y"
                onChange={(event) => {
                  setReason(event.currentTarget.value)
                }}
              />
              <InputGroupAddon align="block-end" bordered className="justify-end">
                <CharacterCount length={reason.length} maxLength={MAX_MODERATION_REASON_LENGTH} />
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription>
              Use at least {MIN_MODERATION_REASON_LENGTH} characters. This reason is saved in the
              audit log.
            </FieldDescription>
          </Field>
        </CredenzaBody>
        <CredenzaFooter>
          <CredenzaClose render={<Button variant="outline" />}>Cancel</CredenzaClose>
          <Button
            variant={action === "hide" ? "destructive" : "default"}
            disabled={reason.trim().length < MIN_MODERATION_REASON_LENGTH || mutation.isPending}
            onClick={() => {
              mutation.mutate()
            }}
          >
            {mutation.isPending ? (
              <>
                <Spinner data-icon="inline-start" />
                Saving…
              </>
            ) : action === "hide" ? (
              `Hide ${target}`
            ) : (
              `Restore ${target}`
            )}
          </Button>
        </CredenzaFooter>
      </CredenzaContent>
    </Credenza>
  )
}

function MediaAction({ row }: { row: AdminRow }) {
  const router = useRouter()
  const runAction = useAtomSet(adminActionAtom, { mode: "promise" })
  const mutation = useMutation({
    mutationFn: () =>
      runAction({
        run: () => cleanupAdminMedia({ data: { id: row.id } }),
        onDone: () => {
          toast.success("Media cleanup queued")
        },
        router,
      }),
    onError: () => toast.error("The media cleanup could not be queued."),
  })
  if (!row.status || !["pending", "uploading", "processing", "failed"].includes(row.status)) {
    return null
  }
  return (
    <ConfirmationAction
      label="Remove"
      title="Remove this unfinished media?"
      description="The original file and any incomplete provider upload will be cleaned up."
      destructive
      disabled={mutation.isPending}
      onConfirm={() => {
        mutation.mutate()
      }}
    />
  )
}

function JobAction({ row }: { row: AdminRow }) {
  const router = useRouter()
  const runAction = useAtomSet(adminActionAtom, { mode: "promise" })
  const mutation = useMutation({
    mutationFn: () =>
      runAction({
        run: () => retryAdminJob({ data: { id: row.id } }),
        onDone: () => {
          toast.success("Job queued again")
        },
        router,
      }),
    onError: (error) =>
      toast.error(adminActionMessage(error) ?? "The job could not be queued again."),
  })
  // A running job still holds its lease, so retrying it would run the work twice.
  if (row.status === "complete" || row.status === "running") return null
  return (
    <ConfirmationAction
      label="Retry"
      title="Retry this job?"
      description="The existing job payload will be sent to the queue again."
      disabled={mutation.isPending}
      onConfirm={() => {
        mutation.mutate()
      }}
    />
  )
}

function ReportAction({ row }: { row: AdminRow }) {
  const router = useRouter()
  const runAction = useAtomSet(adminActionAtom, { mode: "promise" })
  const mutation = useMutation({
    mutationFn: (resolution: "resolved" | "dismissed") =>
      runAction({
        run: () => resolveContentReport({ data: { id: row.id, resolution } }),
        onDone: () => {
          toast.success(resolution === "resolved" ? "Report resolved" : "Report dismissed")
        },
        router,
      }),
    onError: () => toast.error("The report could not be updated."),
  })
  if (row.status !== "open") return null
  return (
    <ButtonGroup aria-label="Report actions">
      <ConfirmationAction
        label="Resolve"
        title="Mark this report resolved?"
        description="Use this after the reported content has been reviewed and any needed action is complete."
        disabled={mutation.isPending}
        onConfirm={() => {
          mutation.mutate("resolved")
        }}
      />
      <ConfirmationAction
        label="Dismiss"
        title="Dismiss this report?"
        description="The report will be closed without a moderation action."
        disabled={mutation.isPending}
        onConfirm={() => {
          mutation.mutate("dismissed")
        }}
      />
    </ButtonGroup>
  )
}

function RowAction({ row, section }: { row: AdminRow; section: AdminSection }) {
  if (section === "posts" || section === "comments") {
    // Only published content can be hidden and only moderated content can be restored.
    if (row.status !== "published" && row.status !== "moderated") return null
    return <ModerationAction row={row} section={section} />
  }
  if (section === "reports") return <ReportAction row={row} />
  if (section === "media") return <MediaAction row={row} />
  if (section === "jobs") return <JobAction row={row} />
  return null
}

export const Route = createFileRoute("/admin/$section")({
  validateSearch: Schema.toStandardSchemaV1(searchSchema, { parseOptions: { errors: "all" } }),
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) =>
    runRouteEffect(
      Effect.gen(function* () {
        // An unknown section is a missing page, not a failed load.
        const section = Schema.decodeUnknownOption(sectionSchema)(params.section)
        if (Option.isNone(section)) return yield* Effect.fail(notFound())
        const input = {
          section: section.value,
          query: deps.q,
          cursor: deps.cursor || undefined,
          direction: deps.direction,
        }
        yield* startQuery(() => context.queryClient.query(adminRowsQueryOptions(input)))
        return input
      }),
    ),
  head: ({ params }) => ({
    meta: [{ title: `${getAdminSection(params.section)?.label ?? "Administration"} · PistonPost` }],
  }),
  component: AdminTable,
  pendingComponent: AdminTablePending,
})

function AdminTableFrame({ section, children }: { section: AdminSection; children: ReactNode }) {
  const details = getAdminSection(section)
  if (!details) renderNotFound()
  return (
    <AdminPage current={section}>
      <AdminPageHeader title={details.label} description={details.description} />
      {children}
    </AdminPage>
  )
}

function AdminTablePending() {
  const { section } = Route.useParams()
  const parsedSection = Schema.decodeUnknownOption(sectionSchema)(section)
  if (Option.isNone(parsedSection)) return null
  return (
    <AdminTableFrame section={parsedSection.value}>
      <AdminTableSkeleton />
    </AdminTableFrame>
  )
}

function AdminTable() {
  const input = Route.useLoaderData()
  const result = useQuery({
    ...adminRowsQueryOptions(input),
    placeholderData: keepPreviousData,
  })
  // The server never waits for this query, so it always renders the skeleton. Rows that stream
  // in before hydration must wait, or the first client render would not match the server HTML.
  const hydrated = useHydrated()
  const { section } = Route.useParams()
  const search = Route.useSearch()
  const parsedSection = Schema.decodeUnknownResult(sectionSchema, { errors: "all" })(section)
  if (!Result.isSuccess(parsedSection)) renderNotFound()
  return (
    <AdminTableFrame section={parsedSection.success}>
      {result.error ? (
        <AdminLoadError
          onRetry={() => {
            void result.refetch()
          }}
        />
      ) : null}
      {/* After a failed search, the previous rows stay visible below the error. */}
      {result.error && !result.data ? null : !result.data || !hydrated ? (
        <AdminTableSkeleton />
      ) : (
        <AdminTableView
          key={parsedSection.success}
          result={result.data}
          refreshing={result.isFetching}
          section={parsedSection.success}
          search={search}
        />
      )}
    </AdminTableFrame>
  )
}

function AdminTableView({
  result,
  refreshing,
  section,
  search,
}: {
  result: Awaited<ReturnType<typeof getAdminRows>>
  refreshing: boolean
  section: AdminSection
  search: (typeof searchSchema)["Type"]
}) {
  const details = getAdminSection(section)
  if (!details) renderNotFound()
  const navigate = useNavigate()
  const delaySearch = useAtomSet(adminSearchDelayAtom)
  const trail = parseCursorTrail(search.trail)
  const previousPage = popCursorTrail(trail)
  const [query, setQuery] = useState(search.q)
  // The last search this page sent to the URL. When the URL search changes to anything else, the
  // change came from elsewhere, such as a section tab that clears it, so the box follows it.
  const [submittedQuery, setSubmittedQuery] = useState(search.q)
  const [seenQuery, setSeenQuery] = useState(search.q)
  if (search.q !== seenQuery) {
    setSeenQuery(search.q)
    if (search.q !== submittedQuery) {
      setSubmittedQuery(search.q)
      setQuery(search.q)
    }
  }

  useEffect(() => {
    if (query === search.q) return undefined
    delaySearch(() => {
      setSubmittedQuery(query)
      void navigate({
        to: "/admin/$section",
        params: { section },
        search: { ...search, q: query, cursor: "", trail: "" },
        replace: true,
      })
    })
    return () => {
      delaySearch(Atom.Interrupt)
    }
  }, [query, navigate, search, section, delaySearch])

  const columns = column.columns([
    column.accessor("primary", {
      header: details.primaryLabel,
      enableSorting: false,
      cell: ({ getValue, row }) => {
        const content = (
          <span className="line-clamp-2 max-w-96 min-w-48 wrap-break-word whitespace-normal">
            {getValue()}
          </span>
        )
        return row.original.href ? (
          <Link className="underline-offset-4 hover:underline" to={row.original.href}>
            {content}
          </Link>
        ) : (
          content
        )
      },
    }),
    column.accessor("secondary", {
      header: details.secondaryLabel,
      enableSorting: false,
      cell: ({ getValue }) =>
        section === "reports" ? (
          <Link className="text-sm underline underline-offset-4" to={getValue()}>
            Open reported content
          </Link>
        ) : (
          <span className="block max-w-72 truncate text-muted-foreground">{getValue()}</span>
        ),
    }),
    column.accessor("status", {
      header: details.statusLabel,
      enableSorting: false,
      cell: ({ getValue }) =>
        section === "audit" ? (
          <code className="block max-w-56 truncate text-xs text-muted-foreground">
            {getValue()}
          </code>
        ) : (
          <Badge variant="outline">{humanizeStatus(getValue())}</Badge>
        ),
    }),
    column.accessor("createdAt", {
      header: "Created",
      cell: ({ getValue }) => <DateTime value={getValue()} presentation="absolute" />,
    }),
    column.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => <RowAction row={row.original} section={section} />,
    }),
  ])

  return (
    <div className="flex flex-col gap-5">
      <div className="max-w-sm">
        <InputGroup>
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={details.searchPlaceholder.replace("…", "")}
            name="admin-search"
            type="search"
            autoComplete="off"
            placeholder={details.searchPlaceholder}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value)
            }}
          />
          {refreshing ? (
            <InputGroupAddon align="inline-end">
              <Spinner aria-hidden="true" />
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        <span className="sr-only" role="status" aria-live="polite">
          {refreshing ? "Updating results…" : ""}
        </span>
      </div>
      <div aria-busy={refreshing}>
        <DataTable
          data={result.rows}
          columns={columns}
          getRowId={(row) => row.id}
          emptyMessage={`No ${details.label.toLocaleLowerCase("en-US")} match this view.`}
          urlState={{
            sort: search.sort,
            direction: search.direction,
            page: 0,
            hidden: search.hidden ? search.hidden.split(",") : [],
          }}
          onUrlStateChange={(next: DataTableUrlState) => {
            // Clearing the sort falls back to newest first, so compare the order that is applied.
            const sort = next.sort || "createdAt"
            const direction = next.sort ? next.direction : "desc"
            const keepsOrder = sort === search.sort && direction === search.direction
            void navigate({
              to: "/admin/$section",
              params: { section },
              search: {
                ...search,
                sort,
                direction,
                cursor: keepsOrder ? search.cursor : "",
                trail: keepsOrder ? search.trail : "",
                hidden: next.hidden.join(","),
              },
              replace: true,
            })
          }}
          cursorPagination={{
            page: trail.length + 1,
            previousLink:
              trail.length > 0 ? (
                <Link
                  to="/admin/$section"
                  params={{ section }}
                  search={{
                    ...search,
                    cursor: previousPage.cursor,
                    trail: previousPage.trail.join(","),
                  }}
                />
              ) : null,
            nextLink: result.nextCursor ? (
              <Link
                to="/admin/$section"
                params={{ section }}
                search={{
                  ...search,
                  cursor: result.nextCursor,
                  trail: pushCursorTrail(trail, search.cursor).join(","),
                }}
              />
            ) : null,
          }}
        />
      </div>
    </div>
  )
}
