import { describe, expect, test } from "bun:test"

import { Record as EffectRecord } from "effect"

// The shadcn lint exception lists may only shrink. Lower a baseline when you remove an
// exception. Do not raise one: fix the code or ask for a component variant instead.
const baseline = {
  overrideFiles: 3,
  contracts: 28,
  contractAllowances: 60,
  arbitraryValueAllowances: 0,
  unknownClassAllowances: 1,
  applyArbitraryValues: 0,
  applyPaletteColors: 0,
}

// Every contract must reject arbitrary variants. "[*:*" also rejects arbitrary properties,
// which a contract may allow by denying only leading arbitrary variants with "[*]:*".
const requiredDeny = ["*-[*:*", "*:[*]:*", "*:*!"]
const leadingVariantDeny = ["[*:*", "[*]:*"]

type RuleEntry = string | readonly [string, ...unknown[]]
type Contract = { pattern: string; allow?: string[]; deny?: string[] }
type RuleOptions = { allow?: string[]; deny?: string[]; contracts?: Contract[] }
type LintConfig = {
  rules: Record<string, RuleEntry>
  overrides?: { files: string[]; rules: Record<string, RuleEntry> }[]
}

function ruleOptions(config: LintConfig, rule: string): RuleOptions {
  const entry = config.rules[rule]
  if (!Array.isArray(entry)) return {}
  return (entry[1] ?? {}) as RuleOptions
}

const extraEntries = (entries: string[] | undefined) =>
  (entries ?? []).filter((entry) => entry !== "layout").length

function measureUiLintExceptions(config: LintConfig) {
  const restyle = ruleOptions(config, "shadcn/no-restyle")
  const contracts = restyle.contracts ?? []
  const overrideFiles = new Set(
    (config.overrides ?? [])
      .filter((override) =>
        EffectRecord.keys(override.rules).some((rule) => rule.startsWith("shadcn/")),
      )
      .flatMap((override) => override.files),
  )

  return {
    overrideFiles: overrideFiles.size,
    contracts: contracts.length,
    contractAllowances: contracts.reduce((sum, contract) => sum + extraEntries(contract.allow), 0),
    arbitraryValueAllowances: extraEntries(ruleOptions(config, "shadcn/no-arbitrary-values").allow),
    unknownClassAllowances: (ruleOptions(config, "shadcn/no-unknown-classes").allow ?? []).length,
    contractsAllowingSelectorVariants: contracts
      .filter((contract) => {
        const deny = contract.deny ?? restyle.deny ?? []
        return (
          !requiredDeny.every((entry) => deny.includes(entry)) ||
          !leadingVariantDeny.some((entry) => deny.includes(entry))
        )
      })
      .map((contract) => contract.pattern),
  }
}

// The shadcn rules cannot see classes inside CSS @apply, so count those separately.
const paletteColor =
  /^(?:bg|text|border(?:-[xytrbles])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|placeholder|caret|accent|decoration|shadow|inset-shadow)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|black|white)(?:\/\d+)?$/u
const arbitraryColor = /^[a-z-]+-\[(?:#|rgb|hsl|oklch|oklab|lab|lch|color)/u

/** Removes variants such as `md:` or `[&>p]:` and the important modifier from a class. */
function utilityOf(className: string) {
  let depth = 0
  let start = 0
  for (let index = 0; index < className.length; index++) {
    const character = className[index]
    if (character === "[" || character === "(") depth++
    else if (character === "]" || character === ")") depth--
    else if (character === ":" && depth === 0) start = index + 1
  }
  return className.slice(start).replaceAll(/^!|!$/gu, "").replace(/^-/u, "")
}

function measureApplyExceptions(css: string) {
  const classes = [...css.matchAll(/@apply\s+([^;]+);/gu)].flatMap((match) =>
    (match[1] ?? "")
      .split(/\s+/u)
      .filter(Boolean)
      .map((className) => utilityOf(className)),
  )
  return {
    applyArbitraryValues: classes.filter((utility) => utility.includes("[")).length,
    applyPaletteColors: classes.filter(
      (utility) => paletteColor.test(utility) || arbitraryColor.test(utility),
    ).length,
  }
}

async function loadCss() {
  const files = new Bun.Glob("src/**/*.css").scan({ cwd: new URL("..", import.meta.url).pathname })
  const sources = []
  for await (const file of files) {
    sources.push(await Bun.file(new URL(`../${file}`, import.meta.url)).text())
  }
  return sources.join("\n")
}

async function loadConfig(): Promise<LintConfig> {
  const text = await Bun.file(new URL("../.oxlintrc.json", import.meta.url)).text()
  return Bun.JSONC.parse(text) as LintConfig
}

describe("UI lint exceptions", () => {
  test("do not grow past the recorded baseline", async () => {
    const counts = {
      ...measureUiLintExceptions(await loadConfig()),
      ...measureApplyExceptions(await loadCss()),
    }
    const grown = EffectRecord.toEntries(baseline)
      .filter(([name, limit]) => counts[name] > limit)
      .map(([name, limit]) => `${name}: ${counts[name]} > ${limit}`)

    expect(grown).toStrictEqual([])
  })

  test("deny arbitrary selector variants on every contract", async () => {
    expect(
      measureUiLintExceptions(await loadConfig()).contractsAllowingSelectorVariants,
    ).toStrictEqual([])
  })

  test("count exceptions and inherited denies", () => {
    expect(
      measureUiLintExceptions({
        rules: {
          "shadcn/no-restyle": [
            "error",
            {
              allow: ["layout"],
              deny: ["[*:*", ...requiredDeny],
              contracts: [
                { pattern: "^Card$", allow: ["layout", "p-4", "spacing"] },
                { pattern: "^Badge$", allow: ["layout"], deny: ["[*]:*", ...requiredDeny] },
                { pattern: "^Chip$", allow: ["layout"], deny: ["*:*!"] },
              ],
            },
          ],
          "shadcn/no-arbitrary-values": ["error", { allow: ["layout", "w-[--x]"] }],
        },
        overrides: [
          { files: ["a.tsx", "b.tsx"], rules: { "shadcn/no-inline-styles": "off" } },
          { files: ["b.tsx", "c.ts"], rules: { "shadcn/no-restyle": "off" } },
          { files: ["d.ts"], rules: { "eslint/no-console": "off" } },
        ],
      }),
    ).toStrictEqual({
      overrideFiles: 3,
      contracts: 3,
      contractAllowances: 2,
      arbitraryValueAllowances: 1,
      unknownClassAllowances: 0,
      contractsAllowingSelectorVariants: ["^Chip$"],
    })
  })

  test("count arbitrary values and palette colors inside @apply", () => {
    const clean = ".a { @apply bg-background text-foreground md:scroll-pt-0; }"
    expect(measureApplyExceptions(clean)).toStrictEqual({
      applyArbitraryValues: 0,
      applyPaletteColors: 0,
    })
    expect(
      measureApplyExceptions(`${clean}
        .b {
          @apply hover:bg-gray-100 text-white/80 !border-red-500 [&>p]:mt-2;
          @apply w-[13px] dark:bg-[#fff];
        }`),
    ).toStrictEqual({ applyArbitraryValues: 2, applyPaletteColors: 4 })
  })
})
