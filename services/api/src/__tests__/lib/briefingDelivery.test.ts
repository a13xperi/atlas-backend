/**
 * Briefing delivery dispatcher tests
 */

import { deliverBriefing } from "../../lib/briefingDelivery";
import { sendTelegramMessage } from "../../lib/telegramClient";

jest.mock("../../lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock("../../lib/telegramClient", () => ({
  sendTelegramMessage: jest.fn(),
  formatTelegramDispatchMessage: jest.fn((type, message) => `${type.toUpperCase()}\n\n${message}`),
}));

jest.mock("../../lib/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import { prisma } from "../../lib/prisma";

const mockPrisma = prisma as jest.Mocked<typeof prisma>;

const briefing = {
  id: "b-1",
  userId: "u-1",
  title: "Morning Brief",
  summary: "Summary here",
};

describe("deliverBriefing", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns true for portal delivery (no-op)", async () => {
    const ok = await deliverBriefing(briefing, "PORTAL");
    expect(ok).toBe(true);
  });

  it("returns true for in-app delivery (no-op)", async () => {
    const ok = await deliverBriefing(briefing, "in-app");
    expect(ok).toBe(true);
  });

  it("sends Telegram message when chat is linked", async () => {
    (mockPrisma.user.findUnique as jest.Mock).mockResolvedValueOnce({ telegramChatId: "chat-1" });
    (sendTelegramMessage as jest.Mock).mockResolvedValueOnce(true);

    const ok = await deliverBriefing(briefing, "telegram");

    expect(ok).toBe(true);
    expect(sendTelegramMessage).toHaveBeenCalledWith("chat-1", expect.stringContaining("Morning Brief"));
  });

  it("returns false when Telegram chat is not linked", async () => {
    (mockPrisma.user.findUnique as jest.Mock).mockResolvedValueOnce({ telegramChatId: null });

    const ok = await deliverBriefing(briefing, "telegram");

    expect(ok).toBe(false);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it("returns false for email (stubbed)", async () => {
    const ok = await deliverBriefing(briefing, "email");
    expect(ok).toBe(false);
  });

  it("returns false for slack (stubbed)", async () => {
    const ok = await deliverBriefing(briefing, "slack");
    expect(ok).toBe(false);
  });
});
