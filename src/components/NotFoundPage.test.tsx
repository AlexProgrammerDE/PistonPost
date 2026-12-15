import { expect, test } from "bun:test"

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router"
import { renderToString } from "react-dom/server"

import { Auth } from "./auth/auth"
import { Settings } from "./auth/settings/settings"
import { NotFoundPage } from "./NotFoundPage"
import { AuthenticationProvider } from "./providers"

function render(children: React.ReactNode) {
  const queryClient = new QueryClient()
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  return renderToString(
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>
        <AuthenticationProvider accountActivity={false} queryClient={queryClient}>
          {children}
        </AuthenticationProvider>
      </RouterContextProvider>
    </QueryClientProvider>,
  )
}

test("a missing page offers a route back to public posts", () => {
  const html = render(<NotFoundPage />)
  expect(html).toContain("<h1>Page not found</h1>")
  expect(html).toContain('href="/"')
  expect(html).toContain("Back to latest posts")
})

test.each([
  ["auth", Auth],
  ["settings", Settings],
] as const)("an unavailable %s panel stays inside its account layout", (_, Panel) => {
  const html = render(<Panel path="unknown" />)
  expect(html).toContain("<h2>Page not found</h2>")
  expect(html).not.toContain("<main")
  expect(html).toContain('href="/"')
  expect(html).not.toContain("<form")
})
