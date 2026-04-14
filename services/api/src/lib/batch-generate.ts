import { prisma } from "./prisma";
import { complete } from "./providers";
import { logger } from "./logger";
import { normalizeGeneratedTweet } from "./draft-generation";
import { computeConfidence, computeEngagement } from "./generate";
import { buildBatchTweetPrompt } from "./prompt";
import type { Insight } from "./content-extraction";

export interface BatchDraft {
  id: string;
  content: string;
  angle: string;
  score: number;
  qualityScore: number;
  status: "DRAFT";
}

export interface BatchResult {
  drafts: BatchDraft[];
  campaign?: { id: string; title: string };
}

interface BatchOptions {
  userId: string;
  insights: Insight[];
  sourceContent: string;
  sourceType: string;
  sourceUrl?: string;
  tone?: string;
  createCampaign?: boolean;
  campaignTitle?: string;
  campaignDescription?: string;
}

function computeScore(confidence: number, predictedEngagement: number): number {
  const engagementFactor = Math.min(Math.max(predictedEngagement, 0) / 2500, 1);
  return Math.round((confidence * 0.7 + engagementFactor * 0.3) * 100) / 100;
}

function defaultCampaignTitle(sourceType: string): string {
  const day = new Date().toISOString().split("T")[0];
  return `${sourceType} Campaign - ${day}`;
}

export async function batchGenerateDrafts(options: BatchOptions): Promise<BatchResult> {
  const {
    userId,
    insights,
    sourceContent,
    sourceType,
    sourceUrl,
    tone,
    createCampaign,
    campaignTitle,
    campaignDescription,
  } = options;

  let campaign: { id: string; title: string } | undefined;
  if (createCampaign) {
    const created = await prisma.campaign.create({
      data: {
        userId,
        name: campaignTitle || defaultCampaignTitle(sourceType),
        description:
          campaignDescription ||
          (sourceUrl
            ? `Generated from ${sourceUrl}`
            : `Batch generated from ${sourceType.toLowerCase()} content`),
      },
    });
    campaign = { id: created.id, title: created.name };
  }

  // Fetch voice profile once (mirrors fetchVoiceStep)
  const profile = await prisma.voiceProfile.findUnique({
    where: { userId },
  });

  if (!profile) {
    throw new Error("Voice profile not found. Complete onboarding first.");
  }

  if (profile.tweetsAnalyzed < 20) {
    const draftCount = await prisma.tweetDraft.count({
      where: { userId },
    });
    if (draftCount === 0) {
      throw new Error(
        `Voice profile not fully calibrated. You need at least 20 tweets analyzed (${profile.tweetsAnalyzed} analyzed so far).`
      );
    }
  }

  const voiceProfile = {
    humor: profile.humor,
    formality: profile.formality,
    brevity: profile.brevity,
    contrarianTone: profile.contrarianTone,
    directness: profile.directness,
    warmth: profile.warmth,
    technicalDepth: profile.technicalDepth,
    confidence: profile.confidence,
    evidenceOrientation: profile.evidenceOrientation,
    solutionOrientation: profile.solutionOrientation,
    socialPosture: profile.socialPosture,
    selfPromotionalIntensity: profile.selfPromotionalIntensity,
    maturity: profile.maturity,
    analysis: profile.analysis,
  };

  // Fetch recent drafts once (mirrors fetchRecentDraftsStep)
  const recent = await prisma.tweetDraft.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { content: true },
  });
  const recentDrafts = recent.length > 0 ? recent.map((d) => d.content) : undefined;

  const { system, userMessage } = buildBatchTweetPrompt({
    voiceProfile,
    sourceContent: sourceContent.slice(0, 10_000),
    sourceType,
    angles: insights.map((i) => ({
      angle: i.angle,
      title: i.title,
      summary: i.summary,
      keyQuote: i.keyQuote,
    })),
    recentDrafts,
    tone,
  });

  let rawResponse: string;
  try {
    const response = await complete({
      taskType: "tweet_generation",
      maxTokens: 2000,
      temperature: 0.7,
      jsonMode: true,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userMessage },
      ],
    });
    rawResponse = response.content;
  } catch (err: any) {
    logger.error({ err: err.message, userId }, "Batch tweet generation failed");
    if (campaign) {
      await prisma.campaign.delete({ where: { id: campaign.id } }).catch((delErr: any) => {
        logger.warn({ campaignId: campaign?.id, err: delErr.message }, "Failed to clean up campaign after batch failure");
      });
    }
    throw new Error("Failed to generate any drafts from the provided insights");
  }

  // Parse the JSON response
  let parsed: unknown;
  try {
    const cleaned = rawResponse.trim().replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    parsed = JSON.parse(cleaned);
  } catch (err: any) {
    logger.error({ err: err.message, rawResponse: rawResponse.slice(0, 500) }, "Failed to parse batch generation response as JSON");
    parsed = null;
  }

  const items = Array.isArray(parsed) ? parsed : null;
  const drafts: BatchDraft[] = [];

  if (items) {
    for (const [index, insight] of insights.entries()) {
      const item = items[index];
      if (!item || typeof item !== "object" || typeof (item as { tweet?: unknown }).tweet !== "string") {
        logger.warn({ index, insight: insight.title }, "Missing or invalid tweet in batch response");
        continue;
      }

      const rawTweet = (item as { tweet: string }).tweet;
      const normalizedContent = normalizeGeneratedTweet(rawTweet);
      if (!normalizedContent) {
        logger.warn({ index, insight: insight.title }, "Empty tweet after normalization");
        continue;
      }

      const genParams = {
        voiceProfile,
        sourceContent: sourceContent.slice(0, 10_000),
        sourceType,
        angleInstruction: `Focus on the "${insight.angle}" angle. Center the tweet on this thesis: ${insight.summary}`,
      };
      const confidence = computeConfidence(normalizedContent, genParams as any);
      const predictedEngagement = computeEngagement(normalizedContent, genParams as any);
      const score = computeScore(confidence, predictedEngagement);

      const draft = await prisma.tweetDraft.create({
        data: {
          userId,
          content: normalizedContent,
          sourceType: sourceType as any,
          sourceContent: sourceContent.slice(0, 50_000),
          confidence,
          predictedEngagement,
          campaignId: campaign?.id,
          sortOrder: campaign ? index + 1 : null,
          version: 1,
        },
      });

      await prisma.analyticsEvent.create({
        data: {
          userId,
          type: "DRAFT_CREATED",
          metadata: {
            batchGeneration: true,
            insightAngle: insight.angle,
            insightTitle: insight.title,
            campaignId: campaign?.id,
          },
        },
      });

      drafts.push({
        id: draft.id,
        content: draft.content,
        angle: insight.angle,
        score,
        qualityScore: Math.round(score * 1000) / 10,
        status: "DRAFT",
      });
    }
  }

  if (drafts.length === 0) {
    if (campaign) {
      await prisma.campaign.delete({ where: { id: campaign.id } }).catch((err: any) => {
        logger.warn({ campaignId: campaign?.id, err: err.message }, "Failed to clean up empty campaign");
      });
    }
    throw new Error("Failed to generate any drafts from the provided insights");
  }

  return { drafts, campaign };
}
