import { Link, useLocation } from "@tanstack/react-router"
import { Newspaper, SquarePen, UsersRound } from "lucide-react"
import { Suspense, useEffect, useState } from "react"

import { ButtonLink } from "@/components/ButtonLink"
import { InstallAppDialog, InstallAppMenuItem } from "@/components/InstallAppDialog"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { lazyNamed } from "@/lib/lazy-named"

const SidebarAccountMenu = lazyNamed(
  () => import("@/components/SidebarAccountMenu"),
  (module) => module.SidebarAccountMenu,
)

const navigationItems = [
  { to: "/", label: "Timeline", icon: Newspaper, exact: true },
  { to: "/following", label: "Following", icon: UsersRound, exact: false },
] as const

// The phone sheet uses 44px rows so links are easy to hit with a thumb. The desktop rail keeps the
// compact upstream height.
const touchRowClassName = "max-md:h-11"

const legalLinks = [
  { to: "/privacy", label: "Privacy" },
  { to: "/cookie-policy", label: "Cookies" },
  { to: "/terms", label: "Terms" },
] as const

function isCurrentPath(pathname: string, to: string, exact: boolean) {
  return exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`)
}

function AccountMenuFallback() {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <div
          role="status"
          aria-label="Loading account menu"
          className="flex h-14 items-center gap-2 px-3"
        >
          <Skeleton shape="circle" className="size-8 shrink-0" />
          <div className="grid flex-1 gap-1.5 group-data-[collapsible=icon]:hidden">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3 w-16" />
          </div>
        </div>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

export function AppSidebar() {
  const { pathname } = useLocation()
  const { isMobile, setOpenMobile, state } = useSidebar()
  // oxlint-disable-next-line react/hook-use-state -- The value is initialized once and remains stable for the mount.
  const [currentYear] = useState(() =>
    new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "UTC" }).format(),
  )
  const [installOpen, setInstallOpen] = useState(false)
  const postActive = pathname === "/posts/new"
  const collapsed = state === "collapsed" && !isMobile

  useEffect(() => {
    if (pathname && isMobile) setOpenMobile(false)
  }, [isMobile, pathname, setOpenMobile])

  function closeMobileSidebar() {
    if (isMobile) setOpenMobile(false)
  }

  return (
    <>
      <Sidebar
        collapsible="icon"
        role="complementary"
        aria-label="Application sidebar"
        data-view-transition-chrome="sidebar"
      >
        <SidebarHeader className="p-0">
          <div className="flex px-4 py-3 group-data-[collapsible=icon]:p-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Link
                    to="/"
                    aria-label="PistonPost home"
                    className="inline-flex w-fit items-center text-sidebar-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                    viewTransition={isMobile ? false : undefined}
                  />
                }
                onClick={closeMobileSidebar}
              >
                <span
                  aria-hidden="true"
                  className="hidden size-8 shrink-0 items-center justify-center font-heading text-xl font-extrabold text-sidebar-primary group-data-[collapsible=icon]:flex"
                >
                  p
                </span>
                <span
                  className="font-heading text-lg font-extrabold tracking-brand group-data-[collapsible=icon]:hidden"
                  translate="no"
                >
                  piston<span className="text-sidebar-primary">post</span>
                </span>
              </TooltipTrigger>
              <TooltipContent
                side="right"
                align="center"
                hidden={state !== "collapsed" || isMobile}
              >
                PistonPost home
              </TooltipContent>
            </Tooltip>
          </div>
        </SidebarHeader>

        <SidebarSeparator className="mx-0 data-horizontal:w-full" />

        <SidebarContent>
          <nav aria-label="Main navigation">
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem className="mb-2">
                    {/* A filled button instead of a menu row, so the main action never looks like
                        the active page marker. */}
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <ButtonLink
                            render={
                              <Link to="/posts/new" viewTransition={isMobile ? false : undefined} />
                            }
                            aria-current={postActive ? "page" : undefined}
                            size={collapsed ? "icon-sm" : "default"}
                            className={collapsed ? undefined : "w-full justify-start max-md:h-11"}
                          />
                        }
                        onClick={closeMobileSidebar}
                      >
                        <SquarePen aria-hidden="true" data-icon="inline-start" />
                        <span className={collapsed ? "sr-only" : undefined}>Post</span>
                      </TooltipTrigger>
                      <TooltipContent side="right" align="center" hidden={!collapsed}>
                        Post
                      </TooltipContent>
                    </Tooltip>
                  </SidebarMenuItem>
                  {navigationItems.map((item) => {
                    const active = isCurrentPath(pathname, item.to, item.exact)
                    const Icon = item.icon

                    return (
                      <SidebarMenuItem key={item.to}>
                        <SidebarMenuButton
                          tooltip={item.label}
                          isActive={active}
                          aria-current={active ? "page" : undefined}
                          className={touchRowClassName}
                          render={
                            <Link to={item.to} viewTransition={isMobile ? false : undefined} />
                          }
                          onClick={closeMobileSidebar}
                        >
                          <Icon aria-hidden="true" />
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )
                  })}
                  <InstallAppMenuItem
                    className={touchRowClassName}
                    onOpen={() => {
                      closeMobileSidebar()
                      setInstallOpen(true)
                    }}
                  />
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </nav>
        </SidebarContent>

        <SidebarFooter className="gap-0 p-0">
          <div className="p-2">
            <Suspense fallback={<AccountMenuFallback />}>
              <SidebarAccountMenu />
            </Suspense>
          </div>
          <div className="flex flex-col group-data-[collapsible=icon]:hidden">
            <SidebarSeparator className="mx-0 data-horizontal:w-full" />
            <div className="flex flex-col gap-2 p-2">
              <nav
                aria-label="Legal"
                className="flex flex-wrap items-center gap-x-1 px-1 text-xs text-sidebar-foreground/70"
              >
                {legalLinks.map((item) => (
                  <Link
                    key={item.to}
                    to={item.to}
                    viewTransition={isMobile ? false : undefined}
                    aria-current={pathname === item.to ? "page" : undefined}
                    className="inline-flex items-center rounded-md px-1 underline-offset-2 outline-none hover:text-sidebar-foreground hover:underline focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:text-sidebar-foreground aria-[current=page]:underline max-md:min-h-11 max-md:px-2 max-md:text-sm"
                    onClick={closeMobileSidebar}
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
              <p className="px-2 text-xs text-sidebar-foreground/70 max-md:px-3">
                © <span suppressHydrationWarning>{currentYear}</span> PistonPost
              </p>
            </div>
          </div>
        </SidebarFooter>

        <SidebarRail />
      </Sidebar>
      <InstallAppDialog open={installOpen} onOpenChange={setInstallOpen} />
    </>
  )
}
