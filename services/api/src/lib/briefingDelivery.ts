/**
 * Briefing Delivery Dispatcher
 *
 * Dispatches generated briefings to the user's preferred channel.
 * - PORTAL / in-app: briefing is already persisted (no-op here)
 * - TELEGRAM / telegram: sends via the Telegram bot API
 * - email / slack: stubbed — adapters not yet wired
 */

import { logger } from "./logger";
import { prisma } from "./prisma";
import { sendTelegramMessage, formatTelegramDispatchMessage } from "./telegramClient";

export type BriefingChannel = "portal" | "in-app" | "telegram" | "email" | "slack";

export interface BriefingPayload {
  id: string;
  userId: string;
  title: string;
  summary: string;
}

function normalizeChannel(channel: string): BriefingChannel {
  const c = channel.toLowerCase().trim();
  if (c === "in-app") return "in-app";
  if (c === "telegram") return "telegram";
  if (c === "email") return "email";
  if (c === "slack") return "slack";
  return "portal";
}

/**
 * Deliver a briefing to the user's configured channel.
 * Returns true if the channel-specific handoff succeeded (or was a no-op for in-app).
 */
export async function deliverBriefing(
  briefing: BriefingPayload,
  rawChannel: string,
): Promise<boolean> {
  const channel = normalizeChannel(rawChannel);

  switch (channel) {
    case "portal":
    case "in-app":
      // Briefing is already persisted by generateBriefingForUser; the frontend polls /history.
      return true;

    case "telegram": {
      const user = await prisma.user.findUnique({
        where: { id: briefing.userId },
        select: { telegramChatId: true },
      });
      if (!user?.telegramChatId) {
        logger.warn({ userId: briefing.userId }, "[briefingDelivery] No Telegram chat linked");
        return false;
      }
      const text = formatTelegramDispatchMessage(
        "digest",
        `${briefing.title}\n\n${briefing.summary}`,
      );
      const ok = await sendTelegramMessage(user.telegramChatId, text);
      if (!ok) {
        logger.error({ userId: briefing.userId }, "[briefingDelivery] Telegram send failed");
      }
      return ok;
    }

    case "email": {
      // TODO: wire email adapter — expects { userId, subject, body }
      logger.info({ userId: briefing.userId }, "[briefingDelivery] Email delivery stubbed");
      return false;
    }

    case "slack": {
      // TODO: wire slack adapter — expects { userId, subject, body }
      logger.info({ userId: briefing.userId }, "[briefingDelivery] Slack delivery stubbed");
      return false;
    }

    default:
      logger.warn({ channel, userId: briefing.userId }, "[briefingDelivery] Unknown channel");
      return false;
  }
}
