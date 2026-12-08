import type { ComponentProps } from "react"

import { Item, ItemGroup } from "@/components/ui/item"
import { cn } from "@/lib/utils"

/** A flush list whose rows are separated by rules instead of gaps or rounded cards. */
export function DividedList({ className, ...props }: ComponentProps<typeof ItemGroup>) {
  return <ItemGroup className={cn("gap-0 border-y", className)} {...props} />
}

/**
 * A row in a DividedList. Rows must be direct children of the list, so the last row can drop
 * its rule. Inset rows keep a little horizontal padding for link rows with hover backgrounds.
 */
export function DividedListItem({
  inset = false,
  className,
  ...props
}: Omit<ComponentProps<typeof Item>, "variant"> & { readonly inset?: boolean }) {
  return (
    <Item
      variant="outline"
      className={cn(
        "rounded-none border-x-0 border-t-0 py-5 last:border-b-0",
        inset ? "px-1 sm:px-3" : "px-0",
        className,
      )}
      {...props}
    />
  )
}
