// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { MvpModelSwitcher } from "@/components/mvp/MvpModelSwitcher";
import { NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import {
  CardsIcon,
  CodeIcon,
  CrosshairIcon,
  GameControllerIcon,
  HeartIcon,
  InfoIcon,
  MapPinIcon,
  PresentationChartIcon,
  RadioactiveIcon,
  RankingIcon,
  ShieldIcon,
  SoccerBallIcon,
  SquaresFourIcon,
  StarIcon,
  TrophyIcon,
  UploadSimpleIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import * as React from "react";
import type { MvpModelChoice } from "@/lib/mvp-model-params";

const socialNavItems = [
  {
    title: "Nightly SM5",
    url: "/nightly",
    icon: <RadioactiveIcon />,
  },
  {
    title: "Nightly Laserball",
    url: "/nightly-lb",
    icon: <SoccerBallIcon />,
  },
];

const competitionNavItems = [
  {
    title: "Browse",
    url: "/competitions",
    icon: <SquaresFourIcon />,
  },
  {
    title: "Standings",
    url: "/standings",
    icon: <TrophyIcon />,
  },
  {
    title: "All Star",
    url: "/all-star",
    icon: <StarIcon />,
  },
];

// "Browse" pages work across social / competition / all scopes. Their links are bare (no query
// string), which reopens the last view from the filter memory.
const browseNavItems = [
  {
    title: "Games",
    url: "/games",
    icon: <GameControllerIcon />,
  },
  {
    title: "Players",
    url: "/players",
    icon: <UsersIcon />,
  },
  {
    title: "Rankings",
    url: "/rankings",
    icon: <RankingIcon />,
  },
  {
    title: "Leaderboards",
    url: "/leaderboards",
    icon: <PresentationChartIcon />,
  },
  {
    title: "Centers",
    url: "/centers",
    icon: <MapPinIcon />,
  },
  {
    title: "Penalties",
    url: "/penalties",
    icon: <CardsIcon />,
  },
  {
    title: "About Rankings",
    url: "/about-rating",
    icon: <InfoIcon />,
  },
  {
    title: "About SM5",
    url: "/about-sm5",
    icon: <InfoIcon />,
  },
  {
    title: "About Laserball",
    url: "/about-laserball",
    icon: <SoccerBallIcon />,
  },
];

export function AppSidebar({
  mvpModels,
  mvpModelCookie,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  mvpModels: MvpModelChoice[];
  mvpModelCookie: string | null;
}) {
  const { data: session } = useSession();

  const roles = session?.user?.roles ?? [];
  const isLoggedIn = session?.user != null;
  const isAdmin = roles.some(
    (r) => r.role === "superAdmin" || r.role === "admin" || r.role === "centerAdmin",
  );
  const canUpload = roles.some(
    (r) =>
      r.role === "superAdmin" ||
      r.role === "admin" ||
      r.role === "centerAdmin" ||
      r.role === "uploader",
  );

  const otherItems = [
    ...(isLoggedIn ? [{ title: "Favorites", url: "/favorites", icon: <HeartIcon /> }] : []),
    ...(canUpload ? [{ title: "Upload", url: "/upload", icon: <UploadSimpleIcon /> }] : []),
    ...(isAdmin ? [{ title: "Admin", url: "/admin", icon: <ShieldIcon /> }] : []),
  ];

  return (
    <Sidebar
      style={{
        top: "var(--header-height)",
        height: "calc(100svh - var(--header-height))",
      }}
      {...props}
    >
      {/* Clears the Christmas lights hanging over it while they are up. */}
      <SidebarHeader className="in-[:has([data-christmas-lights])]:pt-7">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <CrosshairIcon className="size-4" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">LFstats</span>
                  <span className="truncate text-xs">SM5 Statistics</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {otherItems.length > 0 && <NavMain label="User" items={otherItems} />}
        <NavMain label="Social" items={socialNavItems} />
        <NavMain label="Competition" items={competitionNavItems} />
        <NavMain label="Browse" items={browseNavItems} />
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild>
              <Link href="/api-docs">
                <CodeIcon />
                <span>API Docs</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <React.Suspense fallback={null}>
          <MvpModelSwitcher models={mvpModels} initialCookieVersion={mvpModelCookie} />
        </React.Suspense>
        <NavUser />
      </SidebarFooter>
    </Sidebar>
  );
}
