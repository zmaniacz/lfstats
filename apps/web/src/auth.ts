// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { DrizzleAdapter } from "@auth/drizzle-adapter";
import {
  authAccount,
  authSession,
  authUser,
  authVerificationToken,
  getDb,
  getUserRoles,
} from "@lfstats/db";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { logAuthError } from "@/lib/auth-logger";

const UPLOAD_PATHS = ["/upload", "/api/upload"];
const UPLOAD_ROLES = ["superAdmin", "admin", "centerAdmin", "uploader"];

const ADMIN_PATHS = ["/admin"];
const ADMIN_ROLES = ["superAdmin", "admin", "centerAdmin"];

export const { handlers, auth, signIn, signOut } = NextAuth(() => ({
  adapter: DrizzleAdapter(getDb(), {
    usersTable: authUser,
    accountsTable: authAccount,
    sessionsTable: authSession,
    verificationTokensTable: authVerificationToken,
  }),
  providers: [Google],
  session: { strategy: "jwt" },
  logger: { error: logAuthError },
  pages: { error: "/auth/error" },
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) {
        const roles = await getUserRoles(user.id);
        token.userId = user.id;
        token.roles = roles.map((r) => ({
          role: r.role,
          centerId: r.centerId,
        }));
      }
      return token;
    },
    async session({ session, token }) {
      session.user.id = token.userId as string;
      session.user.roles = token.roles as Array<{
        role: "admin" | "centerAdmin" | "uploader" | "superAdmin";
        centerId: string | null;
      }>;
      return session;
    },
    authorized({ auth: session, request: { nextUrl } }) {
      // Whole path segments only: a bare startsWith made "/api/upload" swallow
      // "/api/uploads", whose routes authenticate by API key, not session.
      const under = (p: string) => nextUrl.pathname === p || nextUrl.pathname.startsWith(`${p}/`);
      const isUploadRoute = UPLOAD_PATHS.some(under);
      const isAdminRoute = ADMIN_PATHS.some(under);

      if (!isUploadRoute && !isAdminRoute) return true;

      const isApiRoute = nextUrl.pathname.startsWith("/api/");

      if (!session) {
        if (isApiRoute) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return false; // NextAuth redirects to sign-in
      }

      const roles = session.user.roles ?? [];

      if (isUploadRoute) {
        const hasRole = roles.some((r) => UPLOAD_ROLES.includes(r.role));
        if (!hasRole) {
          if (isApiRoute) {
            return new Response(JSON.stringify({ error: "Forbidden" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            });
          }
          return Response.redirect(new URL("/", nextUrl));
        }
      }

      if (isAdminRoute) {
        const hasRole = roles.some((r) => ADMIN_ROLES.includes(r.role));
        if (!hasRole) {
          return Response.redirect(new URL("/", nextUrl));
        }
      }

      return true;
    },
  },
}));
