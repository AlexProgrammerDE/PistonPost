import type { AdminAuthClient } from "@better-auth-ui/core/plugins/admin"
import { useSession } from "@better-auth-ui/react"

export type AdminRolePermissions = Parameters<
  AdminAuthClient["admin"]["checkRolePermission"]
>[0]["permissions"]

// The server's admin plugin uses the default roles and no adminUserIds. Keep them in step.
const ADMIN_ROLES = ["admin", "user"] as const

function isAdminRole(role: string): role is (typeof ADMIN_ROLES)[number] {
  return ADMIN_ROLES.some((adminRole) => adminRole === role)
}

/**
 * Whether a user role grants every listed admin permission. It checks each of the comma-separated
 * roles and falls back to the default role, like the server's admin plugin.
 */
export function hasAdminRolePermission(
  authClient: AdminAuthClient,
  role: string | null | undefined,
  permissions: AdminRolePermissions,
) {
  return (role || "user")
    .split(",")
    .filter(isAdminRole)
    .some((adminRole) => authClient.admin.checkRolePermission({ role: adminRole, permissions }))
}

/**
 * Checks an admin permission against the signed-in user's role without a request. The admin plugin
 * still checks every admin request on the server, so this only decides what the UI offers.
 */
export function useAdminRolePermission(
  authClient: AdminAuthClient,
  permissions: AdminRolePermissions,
) {
  const { data: session, isPending } = useSession(authClient)
  return {
    isPending,
    allowed: session ? hasAdminRolePermission(authClient, session.user.role, permissions) : false,
  }
}
