import { Router, Response } from "express";
import { prisma } from "../lib/prisma";
import { error, success } from "../lib/response";
import { authenticate, AuthRequest } from "../middleware/auth";

export const featureFlagsRouter = Router({ mergeParams: true });
featureFlagsRouter.use(authenticate);

/**
 * Default flag registry. Mirrors `FLAGS` in atlas-portal/src/lib/feature-flags.ts.
 *
 * On first read of any flag we ensure a row exists in the DB so admins can toggle it
 * from /admin/feature-flags without manually seeding the table. Defaults are conservative
 * (everything off) so new features can be staged before broad rollout.
 */
export const DEFAULT_FLAGS: Array<{
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  rolloutRole: string | null;
}> = [
  {
    key: "draft_queue",
    name: "Draft Queue",
    description: "Intelligent draft queue + scheduling UI on /queue",
    enabled: false,
    rolloutRole: null,
  },
  {
    key: "campaigns",
    name: "Campaigns",
    description: "Campaign engine — PDF/report → multi-tweet workflow",
    enabled: false,
    rolloutRole: null,
  },
  {
    key: "voice_blending",
    name: "Voice Blending",
    description: "Saved voice blends and inspiration mixing",
    enabled: false,
    rolloutRole: null,
  },
  {
    key: "oracle_agent",
    name: "Oracle Agent",
    description: "Persistent AI copilot widget on every page",
    enabled: false,
    rolloutRole: null,
  },
  {
    key: "x_oauth_login",
    name: "X OAuth Login",
    description: "Sign in with X (Twitter) OAuth flow",
    enabled: false,
    rolloutRole: null,
  },
  {
    key: "atlas_arena",
    name: "Atlas Arena",
    description: "Content arena and leaderboards",
    enabled: false,
    rolloutRole: null,
  },
];

/** Require ADMIN role — returns true on success or sends 403 and returns false. */
async function requireAdmin(req: AuthRequest, res: Response): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user || user.role !== "ADMIN") {
    res.status(403).json(error("Admin access required", 403));
    return false;
  }
  return true;
}

/** Ensure every default flag exists in the DB; returns the merged, persisted list. */
async function ensureDefaults() {
  const existing = await prisma.featureFlag.findMany();
  const existingKeys = new Set(existing.map((f: { key: string }) => f.key));
  const missing = DEFAULT_FLAGS.filter((f) => !existingKeys.has(f.key));
  if (missing.length > 0) {
    await prisma.featureFlag.createMany({ data: missing, skipDuplicates: true });
  }
  return prisma.featureFlag.findMany({ orderBy: { key: "asc" } });
}

// GET /api/admin/feature-flags/public — flags visible to the current user (no admin gate).
// IMPORTANT: declare this BEFORE the parameterised PATCH route so it isn't shadowed.
featureFlagsRouter.get("/public", async (req: AuthRequest, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) {
      res.status(401).json(error("Authentication required", 401));
      return;
    }
    const flags = await ensureDefaults();
    const roleRank: Record<string, number> = { ANALYST: 1, MANAGER: 2, ADMIN: 3 };
    const userRank = roleRank[user.role] ?? 0;
    const visible = flags
      .filter((f: { enabled: boolean; rolloutRole: string | null }) => {
        if (!f.enabled) return false;
        if (!f.rolloutRole) return true;
        return userRank >= (roleRank[f.rolloutRole] ?? 99);
      })
      .map((f: { key: string }) => f.key);
    res.json(success({ flags: visible }));
  } catch (err: any) {
    res.status(500).json(error("Failed to load public feature flags", 500));
  }
});

// GET /api/admin/feature-flags — list all flags (auto-seeds defaults on first call)
featureFlagsRouter.get("/", async (req: AuthRequest, res) => {
  try {
    if (!(await requireAdmin(req, res))) return;
    const flags = await ensureDefaults();
    res.json(
      success({
        flags: flags.map(
          (f: {
            key: string;
            name: string;
            description: string | null;
            enabled: boolean;
            rolloutRole: string | null;
            updatedAt: Date;
          }) => ({
            key: f.key,
            name: f.name,
            description: f.description,
            enabled: f.enabled,
            rolloutRole: f.rolloutRole,
            updatedAt: f.updatedAt.toISOString(),
          }),
        ),
      }),
    );
  } catch (err: any) {
    res.status(500).json(error("Failed to load feature flags", 500));
  }
});

// PATCH /api/admin/feature-flags/:key — toggle / update a flag
featureFlagsRouter.patch("/:key", async (req: AuthRequest, res) => {
  try {
    if (!(await requireAdmin(req, res))) return;
    const key = req.params.key as string;
    const { enabled, rolloutRole } = req.body ?? {};

    const data: { enabled?: boolean; rolloutRole?: string | null } = {};
    if (typeof enabled === "boolean") data.enabled = enabled;
    if (rolloutRole === null || typeof rolloutRole === "string") {
      data.rolloutRole = rolloutRole;
    }
    if (Object.keys(data).length === 0) {
      res.status(400).json(error("No fields to update", 400));
      return;
    }

    // Upsert so an admin can toggle a default flag even before it has been seeded.
    const fallback = DEFAULT_FLAGS.find((f) => f.key === key);
    if (!fallback) {
      // Allow updating arbitrary keys that already exist, but reject unknown new keys.
      const existing = await prisma.featureFlag.findUnique({ where: { key } });
      if (!existing) {
        res.status(404).json(error("Unknown feature flag", 404));
        return;
      }
    }

    const flag = await prisma.featureFlag.upsert({
      where: { key },
      update: data,
      create: {
        key,
        name: fallback?.name ?? key,
        description: fallback?.description ?? null,
        enabled: data.enabled ?? fallback?.enabled ?? false,
        rolloutRole: data.rolloutRole ?? fallback?.rolloutRole ?? null,
      },
    });

    res.json(
      success({
        flag: {
          key: flag.key,
          name: flag.name,
          description: flag.description,
          enabled: flag.enabled,
          rolloutRole: flag.rolloutRole,
          updatedAt: flag.updatedAt.toISOString(),
        },
      }),
    );
  } catch (err: any) {
    res.status(500).json(error("Failed to update feature flag", 500));
  }
});
