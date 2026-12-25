"use server";

import crypto from "crypto";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { sendVerificationEmail } from "@/lib/mail";
import { setSession, destroySession, getSession } from "@/lib/auth";
import {
  checkRateLimit,
  getClientIpFromHeaders,
  isValidEmail,
} from "@/lib/security";

function sanitizeError(error: any): string {
  console.error("Auth Server Action Error:", error);
  const msg = error?.message || String(error);
  if (
    msg.includes("prisma") ||
    msg.includes("Invalid `prisma") ||
    msg.includes("connector") ||
    msg.includes("DATABASE_URL") ||
    msg.includes("PrismaClient") ||
    msg.includes("database") ||
    msg.includes("pool")
  ) {
    return "A database configuration error occurred. Please contact the administrator.";
  }
  return msg;
}

export async function signUpAction(data: {
  name: string;
  email: string;
  password: string;
  role: "STUDENT" | "TEACHER" | "ADMIN";
}) {
  try {
    const reqHeaders = await headers();
    const ip = getClientIpFromHeaders(reqHeaders);

    const ipRl = checkRateLimit(`auth:signup:ip:${ip}`, {
      maxRequests: 5,
      windowMs: 15 * 60 * 1000,
      ipToBlockOnAbuse: ip,
      abuseThreshold: 3,
      blockDurationMs: 60 * 60 * 1000,
    });
    if (!ipRl.allowed) {
      return {
        success: false,
        error: `Too many signup attempts. Please try again in ${ipRl.retryAfterSec} seconds.`,
      };
    }

    const name = typeof data.name === "string" ? data.name.trim().slice(0, 100) : "";
    const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    const password = typeof data.password === "string" ? data.password : "";
    // Never allow self-signup as ADMIN
    const role: "STUDENT" | "TEACHER" = data.role === "TEACHER" ? "TEACHER" : "STUDENT";

    if (!name || !email || !password) {
      return { success: false, error: "Missing required fields" };
    }

    if (!isValidEmail(email)) {
      return { success: false, error: "Please enter a valid email address." };
    }

    if (password.length < 8) {
      return { success: false, error: "Password must be at least 8 characters long." };
    }

    const emailCooldown = checkRateLimit(`auth:email-send:${email}`, {
      maxRequests: 1,
      windowMs: 2 * 60 * 1000,
    });
    if (!emailCooldown.allowed) {
      return {
        success: false,
        error: `Verification email already sent. Please wait ${emailCooldown.retryAfterSec} seconds before requesting another.`,
      };
    }

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      if (existingUser.isVerified) {
        return { success: false, error: "Email is already registered and verified." };
      }
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    // Generate cryptographically secure 6 digit code
    const code = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins expiry

    // Save verification code
    await prisma.verificationCode.create({
      data: {
        email,
        code,
        expiresAt,
      },
    });

    // Create or update user
    if (existingUser) {
      await prisma.user.update({
        where: { id: existingUser.id },
        data: {
          name,
          password: hashedPassword,
          role,
        },
      });
    } else {
      await prisma.user.create({
        data: {
          name,
          email,
          password: hashedPassword,
          role,
          isVerified: false,
        },
      });
    }

    // Send email
    const emailRes = await sendVerificationEmail(email, code);
    if (!emailRes.success) {
      return {
        success: true,
        warning: "Account created, but failed to send verification email. Details: " + emailRes.error,
      };
    }

    return { success: true };
  } catch (error: any) {
    return { success: false, error: sanitizeError(error) };
  }
}

export async function verifyCodeAction(data: { email: string; code: string }) {
  try {
    const reqHeaders = await headers();
    const ip = getClientIpFromHeaders(reqHeaders);

    const ipRl = checkRateLimit(`auth:verify:ip:${ip}`, {
      maxRequests: 10,
      windowMs: 15 * 60 * 1000,
      ipToBlockOnAbuse: ip,
      abuseThreshold: 3,
      blockDurationMs: 60 * 60 * 1000,
    });
    if (!ipRl.allowed) {
      return {
        success: false,
        error: `Too many verification attempts. Please try again in ${ipRl.retryAfterSec} seconds.`,
      };
    }

    const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    const code = typeof data.code === "string" ? data.code.trim() : "";

    if (!email || !code) {
      return { success: false, error: "Email and code are required" };
    }

    const emailRl = checkRateLimit(`auth:verify:email:${email}`, {
      maxRequests: 5,
      windowMs: 15 * 60 * 1000,
    });
    if (!emailRl.allowed) {
      return {
        success: false,
        error: "Too many failed verification attempts. Please request a new code later.",
      };
    }

    const verificationRecord = await prisma.verificationCode.findFirst({
      where: {
        email: email.toLowerCase(),
        code: code.trim(),
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });

    if (!verificationRecord) {
      return { success: false, error: "Invalid or expired verification code." };
    }

    // Update user as verified
    await prisma.user.update({
      where: { email: email.toLowerCase() },
      data: { isVerified: true },
    });

    // Clean up verification codes for this email
    await prisma.verificationCode.deleteMany({
      where: { email: email.toLowerCase() },
    });

    return { success: true };
  } catch (error: any) {
    return { success: false, error: sanitizeError(error) };
  }
}

export async function loginAction(data: { email: string; password: string }) {
  try {
    const reqHeaders = await headers();
    const ip = getClientIpFromHeaders(reqHeaders);

    const ipRl = checkRateLimit(`auth:login:ip:${ip}`, {
      maxRequests: 10,
      windowMs: 15 * 60 * 1000,
      ipToBlockOnAbuse: ip,
      abuseThreshold: 4,
      blockDurationMs: 60 * 60 * 1000,
    });
    if (!ipRl.allowed) {
      return {
        success: false,
        error: `Too many login attempts. Please try again in ${ipRl.retryAfterSec} seconds.`,
      };
    }

    const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    const password = typeof data.password === "string" ? data.password : "";

    if (!email || !password) {
      return { success: false, error: "Email and password are required" };
    }

    const emailRl = checkRateLimit(`auth:login:email:${email}`, {
      maxRequests: 6,
      windowMs: 15 * 60 * 1000,
    });
    if (!emailRl.allowed) {
      return {
        success: false,
        error: `Too many login attempts for this account. Try again in ${emailRl.retryAfterSec} seconds.`,
      };
    }

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return { success: false, error: "Invalid email or password." };
    }

    if (!user.isVerified) {
      const emailCooldown = checkRateLimit(`auth:email-send:${email}`, {
        maxRequests: 1,
        windowMs: 2 * 60 * 1000,
      });

      if (emailCooldown.allowed) {
        const code = crypto.randomInt(100000, 1000000).toString();
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        await prisma.verificationCode.create({
          data: {
            email,
            code,
            expiresAt,
          },
        });

        await sendVerificationEmail(email, code);
      }

      return {
        success: false,
        notVerified: true,
        error: emailCooldown.allowed
          ? "Your account is not verified yet. A new verification code has been sent to your email."
          : `Your account is not verified yet. Please check your email or wait ${emailCooldown.retryAfterSec}s before requesting a new code.`,
      };
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return { success: false, error: "Invalid email or password." };
    }

    // Set JWT Session Cookie
    await setSession({ id: user.id, email: user.email, role: user.role });

    return { success: true, role: user.role };
  } catch (error: any) {
    return { success: false, error: sanitizeError(error) };
  }
}

export async function logoutAction() {
  await destroySession();
  return { success: true };
}

export async function getCurrentUserAction() {
  const session = await getSession();
  if (!session) return null;

  try {
    const user = await prisma.user.findUnique({
      where: { id: session.id as number },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });
    return user;
  } catch (error) {
    return null;
  }
}
