import type { Database, SQLQueryBindings } from "bun:sqlite"

type Row = Record<string, unknown>

const writeStatement = /^\s*(?:with\b[\s\S]*?\)\s*)?(?:insert|update|delete|replace)\b/iu

/** A D1 session over bun:sqlite with the statement surface Drizzle's D1 driver calls. */
export function d1Binding(client: Database) {
  const prepare = (query: string, params: SQLQueryBindings[] = []) => {
    const statement = client.query<Row, SQLQueryBindings[]>(query)
    const rows = () => statement.all(...params)
    // A batch result carries both rows and the number of rows that a write changed, like D1.
    const result = () => {
      const results = rows()
      const changes = writeStatement.test(query)
        ? (client.query<{ changes: number }, []>("SELECT changes() AS changes").get()?.changes ?? 0)
        : 0
      return { results, success: true, meta: { changes } }
    }
    return {
      result,
      bind: (...next: SQLQueryBindings[]) => prepare(query, next),
      all: () => Promise.resolve({ results: rows(), success: true, meta: {} }),
      raw: () => Promise.resolve(statement.values(...params)),
      first: () => Promise.resolve(statement.get(...params)),
      run: () =>
        Promise.resolve({
          results: [],
          success: true,
          meta: { changes: statement.run(...params).changes },
        }),
    }
  }
  type Statement = ReturnType<typeof prepare>
  const session = {
    prepare: (query: string) => prepare(query),
    batch: (statements: readonly Statement[]) =>
      Promise.resolve(
        client.transaction(() => statements.map((statement) => statement.result()))(),
      ),
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A test fake implements only the session methods Drizzle's D1 driver calls.
  return { withSession: () => session } as unknown as D1Database
}
