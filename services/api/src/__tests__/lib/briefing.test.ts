/**
 * Briefing generator tests
 */

import { generateBriefingForUser } from "../../lib/briefing";
import { routeCompletion } from "../../lib/providers/router";

jest.mock("../../lib/prisma", () => ({
  prisma: {
    briefing: {
      create: jest.fn(),
    },
  },
}));

jest.mock("../../lib/providers/router", () => ({
  routeCompletion: jest.fn(),
}));

jest.mock("../../lib/logger", () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
  },
}));

import { prisma } from "../../lib/prisma";

const mockPrisma = prisma as jest.Mocked<typeof prisma>;
const mockRouteCompletion = routeCompletion as jest.MockedFunction<typeof routeCompletion>;

describe("generateBriefingForUser", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates a briefing from parsed JSON response", async () => {
    mockRouteCompletion.mockResolvedValueOnce({
      content: JSON.stringify({
        title: "Morning Brief — Monday, April 14, 2026",
        summary: "Markets are moving.",
        sections: [{ heading: "DeFi", emoji: "🚀", bullets: ["Bullet 1"] }],
      }),
      provider: "anthropic",
      latencyMs: 1200,
    } as any);

    (mockPrisma.briefing.create as jest.Mock).mockResolvedValueOnce({
      id: "b-1",
      userId: "u-1",
      title: "Morning Brief — Monday, April 14, 2026",
      summary: "Markets are moving.",
      sections: [{ heading: "DeFi", emoji: "🚀", bullets: ["Bullet 1"] }],
      topics: ["DeFi"],
      sources: ["News"],
      createdAt: new Date(),
    });

    const result = await generateBriefingForUser("u-1", {
      topics: ["DeFi"],
      sources: ["News"],
    });

    expect(result.title).toBe("Morning Brief — Monday, April 14, 2026");
    expect(mockPrisma.briefing.create).toHaveBeenCalled();
  });

  it("falls back to plain-text wrapper when JSON parsing fails", async () => {
    mockRouteCompletion.mockResolvedValueOnce({
      content: "Some plain text response without JSON",
      provider: "openai",
      latencyMs: 800,
    } as any);

    (mockPrisma.briefing.create as jest.Mock).mockResolvedValueOnce({
      id: "b-2",
      userId: "u-1",
    });

    await generateBriefingForUser("u-1");

    const createCall = (mockPrisma.briefing.create as jest.Mock).mock.calls[0][0];
    expect(createCall.data.summary).toBe("Some plain text response without JSON");
  });
});
