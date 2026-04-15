/**
 * Drafts refine route test suite
 * Tests: POST /:id/refine — auth bypass, Zod validation, pipeline integration
 */

jest.mock("../../lib/config", () => ({ config: { JWT_SECRET: "test-secret", NODE_ENV: "test" } }));
jest.mock("../../lib/supabase", () => ({ supabaseAdmin: null }));
jest.mock("../../lib/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock("../../lib/prisma", () => ({
  prisma: {
    tweetDraft: { findFirst: jest.fn(), create: jest.fn() },
    analyticsEvent: { create: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn() },
  },
}));
jest.mock("../../lib/jwt-revocation", () => ({
  isJtiRevoked: jest.fn().mockResolvedValue(false),
  revokeJti: jest.fn(),
  remainingTtlSeconds: jest.fn(),
}));
jest.mock("jsonwebtoken", () => ({ verify: jest.fn() }));
jest.mock("../../lib/pipeline", () => ({ runGenerationPipeline: jest.fn() }));

import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { prisma } from "../../lib/prisma";
import { authenticate } from "../../middleware/auth";
import { draftsRouter } from "../../routes/drafts";
import { runGenerationPipeline } from "../../lib/pipeline";
import { requestIdMiddleware } from "../../middleware/requestId";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware);
  app.use("/api/drafts", authenticate, draftsRouter);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  (jwt.verify as jest.Mock).mockImplementation((tok: string) => {
    if (tok === "valid-user-1") return { userId: "user-1" };
    if (tok === "valid-user-2") return { userId: "user-2" };
    throw new Error("invalid");
  });
  (runGenerationPipeline as jest.Mock).mockResolvedValue({
    ctx: { generatedContent: "refined tweet", confidence: 0.9, predictedEngagement: 0.5, finalVoiceDimensions: null },
  });
  (prisma.tweetDraft.create as jest.Mock).mockResolvedValue({ id: "new-draft-id", content: "refined tweet", version: 2 });
  (prisma.analyticsEvent.create as jest.Mock).mockResolvedValue({});
});

describe("POST /api/drafts/:id/refine", () => {
  it("returns 401 with no auth header", async () => {
    const res = await request(buildApp())
      .post("/api/drafts/draft-1/refine")
      .send({ instruction: "x" });

    expect(res.status).toBe(401);
    expect(prisma.tweetDraft.findFirst).not.toHaveBeenCalled();
    expect(runGenerationPipeline).not.toHaveBeenCalled();
  });

  it("returns 404 when draft not found", async () => {
    (prisma.tweetDraft.findFirst as jest.Mock).mockResolvedValueOnce(null);

    const res = await request(buildApp())
      .post("/api/drafts/missing-id/refine")
      .set("Authorization", "Bearer valid-user-1")
      .send({ instruction: "x" });

    expect(res.status).toBe(404);
    expect(prisma.tweetDraft.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "missing-id", userId: "user-1" } })
    );
    expect(runGenerationPipeline).not.toHaveBeenCalled();
    expect(prisma.tweetDraft.create).not.toHaveBeenCalled();
  });

  it("returns 404 when draft belongs to different user [CRITICAL auth bypass test]", async () => {
    (prisma.tweetDraft.findFirst as jest.Mock).mockImplementation(({ where }: any) => {
      if (where.id === "draft-owned-by-user-1" && where.userId === "user-1") {
        return Promise.resolve({
          id: "draft-owned-by-user-1",
          userId: "user-1",
          content: "orig",
          blendId: "blend-1",
          sourceType: "MANUAL",
          sourceContent: "src",
          version: 1,
        });
      }
      return Promise.resolve(null);
    });

    const res = await request(buildApp())
      .post("/api/drafts/draft-owned-by-user-1/refine")
      .set("Authorization", "Bearer valid-user-2")
      .send({ instruction: "steal" });

    expect(res.status).toBe(404);
    expect(prisma.tweetDraft.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "draft-owned-by-user-1", userId: "user-2" } })
    );
    expect(runGenerationPipeline).not.toHaveBeenCalled();
    expect(prisma.tweetDraft.create).not.toHaveBeenCalled();
  });

  it("returns 400 when instruction missing (Zod)", async () => {
    const res = await request(buildApp())
      .post("/api/drafts/draft-1/refine")
      .set("Authorization", "Bearer valid-user-1")
      .send({});

    expect(res.status).toBe(400);
    expect(runGenerationPipeline).not.toHaveBeenCalled();
  });

  it("refines owned draft, returns 200 with new draft", async () => {
    (prisma.tweetDraft.findFirst as jest.Mock).mockResolvedValueOnce({
      id: "draft-1",
      userId: "user-1",
      content: "orig",
      blendId: "blend-1",
      sourceType: "MANUAL",
      sourceContent: "src",
      version: 1,
    });

    const res = await request(buildApp())
      .post("/api/drafts/draft-1/refine")
      .set("Authorization", "Bearer valid-user-1")
      .send({ instruction: "punchier" });

    expect(res.status).toBe(200);
    expect(runGenerationPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", feedback: "punchier", blendId: "blend-1" })
    );
    expect(prisma.tweetDraft.create).toHaveBeenCalledTimes(1);
    expect(res.body.data.draft.id).toBe("new-draft-id");
  });
});
