/**
 * Voice insights routes test suite
 * Tests GET /insights and GET /insights/summary
 * Mocks: Prisma, voice-insights lib, auth middleware
 */

import request from "supertest";
import express from "express";
import { voiceRouter } from "../../routes/voice";
import { requestIdMiddleware } from "../../middleware/requestId";
import { expectSuccessResponse } from "../helpers/response";

jest.mock("../../middleware/auth", () => ({
  authenticate: jest.fn((req: any, res: any, next: any) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer "))
      return res.status(401).json({ error: "Missing authorization token" });
    req.userId = "user-123";
    next();
  }),
  AuthRequest: {},
}));

jest.mock("../../lib/supabase", () => ({ supabaseAdmin: null }));

// Mock prisma — required by voice.ts module-level import
jest.mock("../../lib/prisma", () => ({
  prisma: {
    voiceProfile: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      upsert: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    referenceVoice: { findMany: jest.fn(), create: jest.fn() },
    savedBlend: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
    blendVoice: { findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() },
    voiceDimensionInsight: { findUnique: jest.fn(), upsert: jest.fn() },
    tweetDraft: { findMany: jest.fn() },
    analyticsEvent: { create: jest.fn() },
  },
}));

// Mock the getVoiceInsights function directly
jest.mock("../../lib/voice-insights", () => ({
  getVoiceInsights: jest.fn(),
}));

import { getVoiceInsights } from "../../lib/voice-insights";
const mockGetVoiceInsights = getVoiceInsights as jest.MockedFunction<typeof getVoiceInsights>;

const app = express();
app.use(express.json());
app.use(requestIdMiddleware);
app.use("/api/voice", voiceRouter);

const AUTH = { Authorization: "Bearer mock_token" };

const mockVoiceInsights = {
  sampleSize: 24,
  avgPerformanceScore: 45.2,
  dimensionScores: [
    {
      dimension: "contrarianTone" as const,
      correlation: 0.73,
      avgValueHighPerformers: 78,
      avgValueLowPerformers: 34,
      impact: "positive" as const,
      recommendation:
        "Strong signal: tweets perform 129% better when contrarian tone is higher. Target ~78/100.",
    },
    {
      dimension: "humor" as const,
      correlation: 0.45,
      avgValueHighPerformers: 70,
      avgValueLowPerformers: 42,
      impact: "positive" as const,
      recommendation:
        "Strong signal: tweets perform 67% better when humor is higher. Target ~70/100.",
    },
    {
      dimension: "formality" as const,
      correlation: -0.32,
      avgValueHighPerformers: 30,
      avgValueLowPerformers: 65,
      impact: "negative" as const,
      recommendation:
        "Moderate signal: formality around 30/100 correlates with better engagement.",
    },
    {
      dimension: "brevity" as const,
      correlation: 0.05,
      avgValueHighPerformers: 51,
      avgValueLowPerformers: 49,
      impact: "neutral" as const,
      recommendation:
        "brevity has minimal impact on engagement — keep at your preferred level.",
    },
  ],
  topCombinations: [],
  recommendations: [
    "Your strongest engagement driver is contrarian tone — keep it around 78/100.",
  ],
  computedAt: "2026-04-08T12:00:00.000Z",
};

beforeAll(() => {
  process.env.JWT_SECRET = "test-secret";
});

afterAll(() => {
  delete process.env.JWT_SECRET;
});

describe("GET /api/voice/insights", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without token", async () => {
    const res = await request(app).get("/api/voice/insights");
    expect(res.status).toBe(401);
  });

  it("returns insufficient_data when no insights are available", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(null);

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    expect(res.status).toBe(200);
    const data = expectSuccessResponse<any>(res.body);
    expect(data.status).toBe("insufficient_data");
    expect(data.insights).toEqual([]);
    expect(data.topPerforming).toEqual([]);
    expect(data.underPerforming).toEqual([]);
    expect(data.lastUpdated).toBeNull();
    expect(data.message).toContain("10 posted drafts");
  });

  it("returns transformed insights with correct structure", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(mockVoiceInsights);

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    expect(res.status).toBe(200);
    const data = expectSuccessResponse<any>(res.body);
    expect(data.status).toBe("ready");
    expect(data.lastUpdated).toBe("2026-04-08T12:00:00.000Z");
    expect(Array.isArray(data.insights)).toBe(true);
    expect(data.insights).toHaveLength(4);

    // Check first insight (contrarianism)
    const first = data.insights[0];
    expect(first.dimension).toBe("contrarian tone");
    expect(first.correlationScore).toBe(0.73);
    expect(first.sampleSize).toBe(24);
    expect(first.trend).toBe("improving");
    expect(typeof first.recommendation).toBe("string");
  });

  it("correctly categorises top and under-performing dimensions", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(mockVoiceInsights);

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    const data = expectSuccessResponse<any>(res.body);
    expect(data.topPerforming).toContain("contrarian tone");
    expect(data.topPerforming).toContain("humor");
    expect(data.underPerforming).toContain("formality");
    // neutral dimension should not appear in either list
    expect(data.topPerforming).not.toContain("brevity");
    expect(data.underPerforming).not.toContain("brevity");
  });

  it("marks neutral dimensions as stable trend", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(mockVoiceInsights);

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    const data = expectSuccessResponse<any>(res.body);
    const brevity = data.insights.find((i: any) => i.dimension === "brevity");
    expect(brevity.trend).toBe("stable");
  });

  it("marks negative-impact dimensions as declining trend", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(mockVoiceInsights);

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    const data = expectSuccessResponse<any>(res.body);
    const formality = data.insights.find((i: any) => i.dimension === "formality");
    expect(formality.trend).toBe("declining");
  });

  it("returns 500 when getVoiceInsights throws", async () => {
    mockGetVoiceInsights.mockRejectedValueOnce(new Error("db down"));

    const res = await request(app).get("/api/voice/insights").set(AUTH);

    expect(res.status).toBe(500);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe("Failed to compute voice insights");
  });
});

describe("GET /api/voice/insights/summary", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without token", async () => {
    const res = await request(app).get("/api/voice/insights/summary");
    expect(res.status).toBe(401);
  });

  it("returns insufficient_data message when no insights exist", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(null);

    const res = await request(app).get("/api/voice/insights/summary").set(AUTH);

    expect(res.status).toBe(200);
    const data = expectSuccessResponse<any>(res.body);
    expect(data.status).toBe("insufficient_data");
    expect(data.summary).toContain("Not enough data");
  });

  it("returns a summary string based on top and bottom dimensions", async () => {
    mockGetVoiceInsights.mockResolvedValueOnce(mockVoiceInsights);

    const res = await request(app).get("/api/voice/insights/summary").set(AUTH);

    expect(res.status).toBe(200);
    const data = expectSuccessResponse<any>(res.body);
    expect(data.status).toBe("ready");
    expect(typeof data.summary).toBe("string");
    expect(data.summary.length).toBeGreaterThan(10);
    // Should mention top-performing dimensions
    expect(data.summary).toContain("contrarian tone");
    expect(data.lastUpdated).toBe("2026-04-08T12:00:00.000Z");
  });

  it("handles case with no strong signals", async () => {
    const neutralInsights = {
      ...mockVoiceInsights,
      dimensionScores: [
        {
          dimension: "humor" as const,
          correlation: 0.05,
          avgValueHighPerformers: 50,
          avgValueLowPerformers: 48,
          impact: "neutral" as const,
          recommendation: "humor has minimal impact on engagement.",
        },
      ],
    };
    mockGetVoiceInsights.mockResolvedValueOnce(neutralInsights);

    const res = await request(app).get("/api/voice/insights/summary").set(AUTH);

    expect(res.status).toBe(200);
    const data = expectSuccessResponse<any>(res.body);
    expect(data.summary).toContain("Not enough engagement data");
  });

  it("returns 500 when getVoiceInsights throws", async () => {
    mockGetVoiceInsights.mockRejectedValueOnce(new Error("db down"));

    const res = await request(app).get("/api/voice/insights/summary").set(AUTH);

    expect(res.status).toBe(500);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe("Failed to generate insights summary");
  });
});
