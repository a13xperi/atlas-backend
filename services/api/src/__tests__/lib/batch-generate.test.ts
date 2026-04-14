jest.mock("../../lib/prisma", () => ({
  prisma: {
    campaign: {
      create: jest.fn(),
      delete: jest.fn(),
    },
    tweetDraft: {
      create: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
    },
    analyticsEvent: {
      create: jest.fn(),
    },
    voiceProfile: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock("../../lib/providers", () => ({
  complete: jest.fn(),
}));

jest.mock("../../lib/logger", () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

import { batchGenerateDrafts } from "../../lib/batch-generate";
import { complete } from "../../lib/providers";
import type { Insight } from "../../lib/content-extraction";

const { prisma } = require("../../lib/prisma");
const mockComplete = complete as jest.Mock;

const testInsights: Insight[] = [
  {
    title: "BTC dominance rising",
    summary: "Bitcoin dominance hit 58%.",
    keyQuote: "BTC dominance reached 58.2%.",
    angle: "data highlight",
  },
  {
    title: "ETH underperforming",
    summary: "Ethereum fees dropped 40%.",
    keyQuote: "Ethereum L1 fees declined to $1.2B.",
    angle: "contrarian take",
  },
  {
    title: "Stablecoins are expanding",
    summary: "Stablecoin supply is climbing into a fresh regime.",
    keyQuote: "Stablecoin supply hit a new all-time high.",
    angle: "prediction",
  },
];

function mockBatchResponse(tweets: string[]) {
  const response = tweets.map((tweet, i) => ({
    angle: testInsights[i]?.angle || "key finding",
    tweet,
  }));
  return {
    content: JSON.stringify(response),
    provider: "anthropic" as const,
    model: "claude-opus-4-1-20250805",
    latencyMs: 1000,
  };
}

const baseVoiceProfile = {
  id: "vp-1",
  userId: "user-1",
  humor: 50,
  formality: 50,
  brevity: 50,
  contrarianTone: 50,
  directness: 5,
  warmth: 5,
  technicalDepth: 5,
  confidence: 5,
  evidenceOrientation: 5,
  solutionOrientation: 5,
  socialPosture: 5,
  selfPromotionalIntensity: 5,
  maturity: "INTERMEDIATE",
  analysis: null,
  tweetsAnalyzed: 25,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("batchGenerateDrafts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.campaign.create.mockResolvedValue({
      id: "campaign-1",
      name: "Test Campaign",
    });
    prisma.campaign.delete.mockResolvedValue({});
    prisma.analyticsEvent.create.mockResolvedValue({});
    prisma.voiceProfile.findUnique.mockResolvedValue(baseVoiceProfile);
    prisma.tweetDraft.count.mockResolvedValue(5);
    prisma.tweetDraft.findMany.mockResolvedValue([]);
  });

  it("generates a draft for each insight in a single LLM call", async () => {
    mockComplete.mockResolvedValueOnce(
      mockBatchResponse([
        "Tweet about BTC dominance rising",
        "Tweet about ETH underperforming",
        "Tweet about Stablecoins are expanding",
      ])
    );

    prisma.tweetDraft.create
      .mockResolvedValueOnce({ id: "draft-0", content: "Tweet about BTC dominance rising" })
      .mockResolvedValueOnce({ id: "draft-1", content: "Tweet about ETH underperforming" })
      .mockResolvedValueOnce({ id: "draft-2", content: "Tweet about Stablecoins are expanding" });

    const result = await batchGenerateDrafts({
      userId: "user-1",
      insights: testInsights,
      sourceContent: "Long report content",
      sourceType: "REPORT",
    });

    expect(result.drafts).toHaveLength(3);
    expect(result.drafts[0].content).toBe("Tweet about BTC dominance rising");
    expect(result.drafts[0].angle).toBe("data highlight");
    expect(result.campaign).toBeUndefined();
    expect(mockComplete).toHaveBeenCalledTimes(1);
    expect(mockComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        taskType: "tweet_generation",
        jsonMode: true,
      })
    );
  });

  it("creates a campaign when requested", async () => {
    mockComplete.mockResolvedValueOnce(
      mockBatchResponse(["Tweet 0", "Tweet 1", "Tweet 2"])
    );

    prisma.tweetDraft.create
      .mockResolvedValueOnce({ id: "draft-0", content: "Tweet 0" })
      .mockResolvedValueOnce({ id: "draft-1", content: "Tweet 1" })
      .mockResolvedValueOnce({ id: "draft-2", content: "Tweet 2" });

    const result = await batchGenerateDrafts({
      userId: "user-1",
      insights: testInsights,
      sourceContent: "Long report content",
      sourceType: "REPORT",
      createCampaign: true,
      campaignTitle: "Crypto Market Q1 Report",
    });

    expect(prisma.campaign.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        name: "Crypto Market Q1 Report",
      }),
    });
    expect(result.campaign).toEqual({ id: "campaign-1", title: "Test Campaign" });
  });

  it("links drafts to the campaign in order", async () => {
    mockComplete.mockResolvedValueOnce(mockBatchResponse(["Tweet 1"]));
    prisma.tweetDraft.create.mockResolvedValueOnce({ id: "draft-1", content: "Tweet 1" });

    await batchGenerateDrafts({
      userId: "user-1",
      insights: [testInsights[0]],
      sourceContent: "Report content",
      sourceType: "REPORT",
      createCampaign: true,
    });

    expect(prisma.tweetDraft.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        campaignId: "campaign-1",
        sortOrder: 1,
      }),
    });
  });

  it("logs analytics for each generated draft", async () => {
    mockComplete.mockResolvedValueOnce(mockBatchResponse(["Tweet 0", "Tweet 1", "Tweet 2"]));

    prisma.tweetDraft.create
      .mockResolvedValueOnce({ id: "draft-0", content: "Tweet 0" })
      .mockResolvedValueOnce({ id: "draft-1", content: "Tweet 1" })
      .mockResolvedValueOnce({ id: "draft-2", content: "Tweet 2" });

    await batchGenerateDrafts({
      userId: "user-1",
      insights: testInsights,
      sourceContent: "Content",
      sourceType: "ARTICLE",
    });

    expect(prisma.analyticsEvent.create).toHaveBeenCalledTimes(3);
    expect(prisma.analyticsEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        type: "DRAFT_CREATED",
        metadata: expect.objectContaining({ batchGeneration: true }),
      }),
    });
  });

  it("throws when the LLM call fails and cleans up the campaign", async () => {
    mockComplete.mockRejectedValueOnce(new Error("AI provider error"));

    await expect(
      batchGenerateDrafts({
        userId: "user-1",
        insights: testInsights,
        sourceContent: "Content",
        sourceType: "REPORT",
        createCampaign: true,
      })
    ).rejects.toThrow("Failed to generate any drafts from the provided insights");

    expect(prisma.campaign.delete).toHaveBeenCalledWith({ where: { id: "campaign-1" } });
  });

  it("throws when every insight returns empty and cleans up the campaign", async () => {
    mockComplete.mockResolvedValueOnce(mockBatchResponse(["", "", ""]));

    await expect(
      batchGenerateDrafts({
        userId: "user-1",
        insights: testInsights,
        sourceContent: "Content",
        sourceType: "REPORT",
        createCampaign: true,
      })
    ).rejects.toThrow("Failed to generate any drafts from the provided insights");

    expect(prisma.campaign.delete).toHaveBeenCalledWith({ where: { id: "campaign-1" } });
  });

  it("skips empty or invalid items in the batch response", async () => {
    mockComplete.mockResolvedValueOnce({
      content: JSON.stringify([
        { angle: "data highlight", tweet: "" },
        { angle: "contrarian take", tweet: "Real tweet" },
        { bad: "no tweet field" },
      ]),
      provider: "anthropic",
      model: "claude-opus-4-1-20250805",
      latencyMs: 500,
    });

    prisma.tweetDraft.create.mockResolvedValueOnce({ id: "draft-1", content: "Real tweet" });

    const result = await batchGenerateDrafts({
      userId: "user-1",
      insights: testInsights,
      sourceContent: "Content",
      sourceType: "ARTICLE",
    });

    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0].content).toBe("Real tweet");
  });

  it("computes score and qualityScore from confidence and engagement", async () => {
    mockComplete.mockResolvedValueOnce(mockBatchResponse(["High quality tweet"]));
    prisma.tweetDraft.create.mockResolvedValueOnce({
      id: "draft-1",
      content: "High quality tweet",
    });

    const result = await batchGenerateDrafts({
      userId: "user-1",
      insights: [testInsights[0]],
      sourceContent: "Content",
      sourceType: "REPORT",
    });

    expect(result.drafts[0].score).toBeGreaterThan(0);
    expect(result.drafts[0].qualityScore).toBeGreaterThan(0);
  });

  it("passes tone into the batch prompt", async () => {
    mockComplete.mockResolvedValueOnce(mockBatchResponse(["Tweet"]));
    prisma.tweetDraft.create.mockResolvedValueOnce({ id: "draft-1", content: "Tweet" });

    await batchGenerateDrafts({
      userId: "user-1",
      insights: [testInsights[0]],
      sourceContent: "Content",
      sourceType: "REPORT",
      tone: "bold",
    });

    const args = mockComplete.mock.calls[0][0];
    expect(args.messages[0].content).toContain("bold");
  });

  it("throws when voice profile is missing", async () => {
    prisma.voiceProfile.findUnique.mockResolvedValueOnce(null);

    await expect(
      batchGenerateDrafts({
        userId: "user-1",
        insights: [testInsights[0]],
        sourceContent: "Content",
        sourceType: "REPORT",
      })
    ).rejects.toThrow("Voice profile not found");
  });

  it("throws when voice profile is not calibrated and no drafts exist", async () => {
    prisma.voiceProfile.findUnique.mockResolvedValueOnce({
      ...baseVoiceProfile,
      tweetsAnalyzed: 5,
    });
    prisma.tweetDraft.count.mockResolvedValueOnce(0);

    await expect(
      batchGenerateDrafts({
        userId: "user-1",
        insights: [testInsights[0]],
        sourceContent: "Content",
        sourceType: "REPORT",
      })
    ).rejects.toThrow("Voice profile not fully calibrated");
  });
});
