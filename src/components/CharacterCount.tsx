import { InputGroupText } from "@/components/ui/input-group"

/** Shows how many characters an input group's control holds, for example "12 / 300". */
export function CharacterCount({
  length,
  maxLength,
}: {
  readonly length: number
  readonly maxLength: number | undefined
}) {
  return (
    <InputGroupText size="sm" className="tabular-nums">
      {length.toLocaleString()} / {maxLength?.toLocaleString() ?? "∞"}
    </InputGroupText>
  )
}
