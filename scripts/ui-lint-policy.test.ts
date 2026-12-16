import { describe, expect, test } from "bun:test"

import { Cause, Effect, Record as EffectRecord, Schema, Stream } from "effect"

import { effectTest } from "@/tests/effect-test"

import { readTestBody } from "../src/tests/read-test-body"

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

const Entries = Schema.String.pipe(Schema.Array, Schema.optional)
const RuleOptions = Schema.Struct({
  allow: Entries,
  deny: Entries,
  contracts: Schema.Struct({ pattern: Schema.String, allow: Entries, deny: Entries }).pipe(
    Schema.Array,
    Schema.optional,
  ),
})
// Other rules may take options of any shape, so only the rules this test reads are decoded.
const RuleEntry = Schema.Union([
  Schema.String,
  Schema.Tuple([Schema.String]),
  Schema.Tuple([Schema.String, RuleOptions]),
])
const Rules = Schema.Record(Schema.String, Schema.Unknown)
const LintConfig = Schema.Struct({
  rules: Rules,
  overrides: Schema.Struct({ files: Schema.Array(Schema.String), rules: Rules }).pipe(
    Schema.Array,
    Schema.optional,
  ),
})
type LintConfig = typeof LintConfig.Type

const ruleOptions = Effect.fn("ruleOptions")(function* (config: LintConfig, rule: string) {
  const entry = yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(RuleEntry))(config.rules[rule])
  if (entry === undefined || typeof entry === "string" || entry.length === 1) return {}
  return entry[1]
})

const extraEntries = (entries: readonly string[] | undefined) =>
  (entries ?? []).filter((entry) => entry !== "layout").length

const measureUiLintExceptions = Effect.fn("measureUiLintExceptions")(function* (
  config: LintConfig,
) {
  const restyle = yield* ruleOptions(config, "shadcn/no-restyle")
  const arbitraryValues = yield* ruleOptions(config, "shadcn/no-arbitrary-values")
  const unknownClasses = yield* ruleOptions(config, "shadcn/no-unknown-classes")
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
    arbitraryValueAllowances: extraEntries(arbitraryValues.allow),
    unknownClassAllowances: (unknownClasses.allow ?? []).length,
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
})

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

const loadCss = Stream.fromAsyncIterable(
  new Bun.Glob("src/**/*.css").scan({ cwd: new URL("..", import.meta.url).pathname }),
  (cause) => new Cause.UnknownError(cause, "Could not enumerate CSS files."),
).pipe(
  Stream.mapEffect((file) =>
    readTestBody(() => Bun.file(new URL(`../${file}`, import.meta.url)).text()),
  ),
  Stream.runCollect,

  Effect.map((sources) => sources.join("\n")),
)

const loadConfig = Effect.gen(function* () {
  const text = yield* readTestBody(() =>
    Bun.file(new URL("../.oxlintrc.json", import.meta.url)).text(),
  )
  const parsed: unknown = Bun.JSONC.parse(text)
  return yield* Schema.decodeUnknownEffect(LintConfig)(parsed)
})

describe("UI lint exceptions", () => {
  effectTest("do not grow past the recorded baseline", () =>
    Effect.gen(function* () {
      const config = yield* loadConfig
      const css = yield* loadCss
      const counts = {
        ...(yield* measureUiLintExceptions(config)),
        ...measureApplyExceptions(css),
      }
      const grown = EffectRecord.toEntries(baseline)
        .filter(([name, limit]) => counts[name] > limit)
        .map(([name, limit]) => `${name}: ${counts[name]} > ${limit}`)

      expect(grown).toStrictEqual([])
    }),
  )

  effectTest("deny arbitrary selector variants on every contract", () =>
    Effect.gen(function* () {
      const config = yield* loadConfig
      const counts = yield* measureUiLintExceptions(config)
      expect(counts.contractsAllowingSelectorVariants).toStrictEqual([])
    }),
  )

  effectTest("count exceptions and inherited denies", () =>
    Effect.gen(function* () {
      const counts = yield* measureUiLintExceptions({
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
      })
      expect(counts).toStrictEqual({
        overrideFiles: 3,
        contracts: 3,
        contractAllowances: 2,
        arbitraryValueAllowances: 1,
        unknownClassAllowances: 0,
        contractsAllowingSelectorVariants: ["^Chip$"],
      })
    }),
  )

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
