import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { error, success } from "../lib/response";
import { validationFailResponse } from "../lib/schemas";
import { authenticate, AuthRequest } from "../middleware/auth";
import { logger } from "../lib/logger";
import { generateBriefingForUser } from "../lib/briefing";

const briefingRouter = Router();
briefingRouter.use(authenticate);

const briefingPreferencesSchema = z.object({
  deliveryTime: z.string(),
  timezone: z.string().optional(),
  topics: z.array(z.string()),
  sources: z.array(z.string()),
  channel: z.string(),
});

// ── Preferences ─────────────────────────────────────────────────

briefingRouter.get("/preferences", async (req: AuthRequest, res) => {
  try {
    const result = await prisma.briefingPreference.findUnique({
      where: { userId: req.userId! },
    });
    res.json(success({ preference: result || null }));
  } catch (err: any) {
    res.status(500).json(error("Failed to fetch briefing preferences"));
  }
});

briefingRouter.put("/preferences", async (req: AuthRequest, res) => {
  try {
    const body = briefingPreferencesSchema.parse(req.body);
    const result = await prisma.briefingPreference.upsert({
      where: { userId: req.userId! },
      create: {
        userId: req.userId!,
        deliveryTime: body.deliveryTime,
        timezone: body.timezone,
        topics: body.topics,
        sources: body.sources,
        channel: body.channel,
      },
      update: {
        deliveryTime: body.deliveryTime,
        timezone: body.timezone,
        topics: body.topics,
        sources: body.sources,
        channel: body.channel,
      },
    });
    res.json(success({ preference: result }));
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json(error("Invalid request", 400, err.errors));
    }
    res.status(500).json(error("Failed to save briefing preferences"));
  }
});

// ── Briefing History ────────────────────────────────────────────

briefingRouter.get("/history", async (req: AuthRequest, res) => {
  try {
    const briefings = await prisma.briefing.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: "desc" },
      take: 14,
    });
    res.json(success({ briefings }));
  } catch (err: any) {
    res.status(500).json(error("Failed to load briefing history"));
  }
});

// ── Generate Briefing ───────────────────────────────────────────

const generateBriefingSchema = z
  .object({
    briefType: z.enum(["morning", "sector", "alpha", "competitor"]).optional(),
  })
  .strict();

briefingRouter.post("/generate", async (req: AuthRequest, res) => {
  const parsed = generateBriefingSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json(validationFailResponse(parsed.error));
  }
  try {
    const preferences = await prisma.briefingPreference.findUnique({
      where: { userId: req.userId! },
    });

    const briefing = await generateBriefingForUser(req.userId!, {
      briefType: parsed.data.briefType,
      topics: preferences?.topics,
      sources: preferences?.sources,
    });

    res.json(success({ briefing }));
  } catch (err: any) {
    logger.error({ error: err?.message }, "Briefing generation failed");
    res.status(500).json(error("Failed to generate briefing"));
  }
});

export default briefingRouter;
