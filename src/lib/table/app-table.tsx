"use client"

import {
  columnFilteringFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  createTableHook,
  filterFns,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  type ColumnDef,
  type ColumnVisibilityState,
  type PaginationState,
  type RowData,
  type SortingState,
} from "@tanstack/react-table"
import { Record } from "effect"
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Columns3, SearchX } from "lucide-react"
import type { ReactElement } from "react"

import { ButtonLink } from "@/components/ButtonLink"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export const pistonPostTableFeatures = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  columnVisibilityFeature,
  columnSizingFeature,
  columnResizingFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  // oxlint-disable-next-line typescript/no-deprecated -- The full built-in set keeps `auto` and named sort functions working; v9 still supports it.
  sortFns,
  // oxlint-disable-next-line typescript/no-deprecated -- The full built-in set keeps `auto` and named filter functions working; v9 still supports it.
  filterFns,
})

export const { useAppTable, createAppColumnHelper } = createTableHook({
  features: pistonPostTableFeatures,
  tableComponents: {},
  cellComponents: {},
  headerComponents: {},
})

export type DataTableUrlState = {
  sort: string
  direction: "asc" | "desc"
  page: number
  hidden: string[]
}

export type DataTableCursorPagination = {
  page: number
  previousLink: ReactElement | null
  nextLink: ReactElement | null
}

export function hiddenColumnIds(state: ColumnVisibilityState) {
  return Record.toEntries(state)
    .filter(([, visible]) => !visible)
    .map(([id]) => id)
    .toSorted()
}

export function parseCursorTrail(value: string) {
  return value ? value.split(",").filter(Boolean) : []
}

export function pushCursorTrail(trail: string[], currentCursor: string) {
  return [...trail, currentCursor || "_"]
}

export function popCursorTrail(trail: string[]) {
  const encodedCursor = trail.at(-1)
  return {
    cursor: encodedCursor === "_" || encodedCursor === undefined ? "" : encodedCursor,
    trail: trail.slice(0, -1),
  }
}

export function DataTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  emptyMessage = "No results match this view.",
  urlState,
  onUrlStateChange,
  cursorPagination,
  showColumnControls = false,
}: {
  data: TData[]
  columns: ColumnDef<typeof pistonPostTableFeatures, TData>[]
  getRowId: (row: TData) => string
  emptyMessage?: string
  urlState?: DataTableUrlState
  onUrlStateChange?: (next: DataTableUrlState) => void
  cursorPagination?: DataTableCursorPagination
  showColumnControls?: boolean
}) {
  const sorting: SortingState = urlState?.sort
    ? [{ id: urlState.sort, desc: urlState.direction === "desc" }]
    : []
  const pagination: PaginationState = { pageIndex: urlState?.page ?? 0, pageSize: 20 }
  const columnVisibility: ColumnVisibilityState = Record.fromEntries(
    (urlState?.hidden ?? []).map((id) => [id, false]),
  )
  const table = useAppTable(
    {
      data,
      columns,
      getRowId,
      initialState: { pagination: { pageIndex: 0, pageSize: 20 } },
      manualPagination: cursorPagination !== undefined,
      manualSorting: cursorPagination !== undefined,
      ...(urlState
        ? {
            state: {
              sorting,
              pagination: cursorPagination ? { pageIndex: 0, pageSize: 20 } : pagination,
              columnVisibility,
            },
            onSortingChange: (updater) => {
              const next = typeof updater === "function" ? updater(sorting) : updater
              const first = next[0]
              onUrlStateChange?.({
                ...urlState,
                sort: first?.id ?? "",
                direction: first?.desc ? "desc" : "asc",
                page: 0,
              })
            },
            onPaginationChange: (updater) => {
              const next = typeof updater === "function" ? updater(pagination) : updater
              onUrlStateChange?.({ ...urlState, page: next.pageIndex })
            },
            onColumnVisibilityChange: (updater) => {
              const next = typeof updater === "function" ? updater(columnVisibility) : updater
              onUrlStateChange?.({
                ...urlState,
                hidden: hiddenColumnIds(next),
              })
            },
          }
        : {}),
    },
    (state) => ({ pagination: state.pagination }),
  )
  const hideableColumns = table.getAllLeafColumns().filter((column) => column.getCanHide())
  const hasPagination = cursorPagination
    ? cursorPagination.previousLink !== null || cursorPagination.nextLink !== null
    : table.getPageCount() > 1

  return (
    <table.AppTable>
      {showColumnControls && hideableColumns.length > 1 ? (
        <div className="mb-3 flex justify-end">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
              <Columns3 aria-hidden="true" data-icon="inline-start" />
              Columns
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Visible columns</DropdownMenuLabel>
              <DropdownMenuGroup>
                {hideableColumns.map((column) => (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    checked={column.getIsVisible()}
                    onCheckedChange={(checked) => {
                      column.toggleVisibility(checked)
                    }}
                  >
                    {typeof column.columnDef.header === "string"
                      ? column.columnDef.header
                      : column.id}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    className="w-(--column-width)"
                    style={{ "--column-width": `${header.getSize()}px` }}
                    aria-sort={
                      header.column.getIsSorted() === "asc"
                        ? "ascending"
                        : header.column.getIsSorted() === "desc"
                          ? "descending"
                          : undefined
                    }
                  >
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="-ml-2"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        <table.FlexRender header={header} />
                        {header.column.getIsSorted() === "asc" ? (
                          <ArrowUp aria-hidden="true" data-icon="inline-end" />
                        ) : header.column.getIsSorted() === "desc" ? (
                          <ArrowDown aria-hidden="true" data-icon="inline-end" />
                        ) : null}
                      </Button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow key={row.id} data-state={row.getIsSelected() ? "selected" : undefined}>
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {table.getRowModel().rows.length === 0 ? (
          <Empty className="min-h-56">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchX aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No results</EmptyTitle>
              <EmptyDescription>{emptyMessage}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
      </div>
      {hasPagination ? (
        <table.Subscribe selector={(state) => state.pagination}>
          {(paginationState) => (
            <div className="mt-4 flex items-center justify-between gap-4 text-sm">
              <p className="text-muted-foreground">
                Page {cursorPagination?.page ?? paginationState.pageIndex + 1}
              </p>
              <Pagination className="mx-0 w-auto">
                <PaginationContent>
                  <PaginationItem>
                    {cursorPagination?.previousLink ? (
                      <ButtonLink
                        render={cursorPagination.previousLink}
                        variant="outline"
                        size="sm"
                        aria-label="Go to previous page"
                      >
                        <ChevronLeft aria-hidden="true" data-icon="inline-start" />
                        Previous
                      </ButtonLink>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={cursorPagination !== undefined || !table.getCanPreviousPage()}
                        onClick={() => {
                          table.previousPage()
                        }}
                      >
                        <ChevronLeft aria-hidden="true" data-icon="inline-start" />
                        Previous
                      </Button>
                    )}
                  </PaginationItem>
                  <PaginationItem>
                    {cursorPagination?.nextLink ? (
                      <ButtonLink
                        render={cursorPagination.nextLink}
                        variant="outline"
                        size="sm"
                        aria-label="Go to next page"
                      >
                        Next
                        <ChevronRight aria-hidden="true" data-icon="inline-end" />
                      </ButtonLink>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={cursorPagination !== undefined || !table.getCanNextPage()}
                        onClick={() => {
                          table.nextPage()
                        }}
                      >
                        Next
                        <ChevronRight aria-hidden="true" data-icon="inline-end" />
                      </Button>
                    )}
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          )}
        </table.Subscribe>
      ) : null}
    </table.AppTable>
  )
}
