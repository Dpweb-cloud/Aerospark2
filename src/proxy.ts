import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  checkRateLimit,
  getClientIpFromHeaders,
  isIpBlocked,
} from "@/lib/security";

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  response.headers.set("X-DNS-Prefetch-Control", "off");

  if (process.env.NODE_ENV === "production") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const ip = getClientIpFromHeaders(request.headers);

  // 1. Check static + dynamic IP blocklist
  const ipStatus = isIpBlocked(ip);
  if (ipStatus.blocked) {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Access denied. Your IP has been temporarily blocked." },
          {
            status: 403,
            headers: {
              "Retry-After": String(ipStatus.retryAfterSec ?? 3600),
            },
          }
        )
      );
    }
    return applySecurityHeaders(
      new NextResponse("Access denied.", { status: 403 })
    );
  }

  // 2. Global API rate limit (60 req/min per IP; auto-bans IP on sustained flood)
  if (pathname.startsWith("/api/")) {
    const rl = checkRateLimit(`api:global:${ip}`, {
      maxRequests: 60,
      windowMs: 60 * 1000,
      ipToBlockOnAbuse: ip,
      abuseThreshold: 5,
      blockDurationMs: 60 * 60 * 1000,
    });

    if (!rl.allowed) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Too many requests. Please try again later." },
          {
            status: rl.blocked ? 403 : 429,
            headers: { "Retry-After": String(rl.retryAfterSec) },
          }
        )
      );
    }
  }

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
