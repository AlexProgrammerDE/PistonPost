import { $ } from "bun"

const before = await $`git status --short --untracked-files=no`.text()

await $`bun run cf:typegen`
await $`bun run build`

const after = await $`git status --short --untracked-files=no`.text()
if (after !== before) {
  process.stderr.write("Generated files are stale. Regenerate them and commit the result.\n")
  process.exitCode = 1
}
