/**
 * Intelligent Draft Queue Scheduling Engine
 *
 * Algorithmic scheduling for tweet drafts — no AI calls, fully deterministic.
 * Recommends optimal posting times based on:
 *   1. User's past engagement patterns (or crypto Twitter peak defaults)
 *   2. Topic diversity (TF-IDF keyword extraction to space out similar content)
 *   3. Voice dimension engagement correlation (VoiceDimensionInsight)
 *   4. Draft quality signals (confidence, predicted engagement)
 */

import { prisma } from "./prisma";
import { logger } from "./logger";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ScheduleSlot {
  draftId: string;
  recommendedTime: string; // ISO-8601
  score: number; // 0-100 composite priority score
  reason: string;
}

export interface ScheduleResult {
  slots: ScheduleSlot[];
  generatedAt: string;
  timezone: string;
}

interface DraftInput {
  id: string;
  content: string;
  status: string;
  confidence: number | null;
  predictedEngagement: number | null;
  voiceDimensionsSnapshot: Record<string, number> | null;
  sourceType: string | null;
  createdAt: Date;
  scheduledAt: Date | null;
  sortOrder: number | null;
}

interface EngagementByHour {
  hour: number; // 0-23 UTC
  avgEngagement: number;
  count: number;
}

interface DimensionScore {
  dimension: string;
  correlation: number;
  avgValueHighPerformers: number;
  impact: "positive" | "negative" | "neutral";
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Crypto Twitter peak hours in EST (UTC-4 during EDT, UTC-5 during EST)
// We use UTC offsets; caller can adjust for timezone.
const DEFAULT_PEAK_HOURS_UTC = [
  13, 14, 15, // 9-11am EST
  17, 18, 19, // 1-3pm EST
  23, 0, 1, // 7-9pm EST
];

// Minimum gap between scheduled posts (minutes)
const MIN_POST_GAP_MINUTES = 90;

// Stop words for keyword extraction
const STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "dare", "ought",
  "used", "to", "of", "in", "for", "on", "with", "at", "by", "from",
  "as", "into", "through", "during", "before", "after", "above", "below",
  "between", "out", "off", "over", "under", "again", "further", "then",
  "once", "here", "there", "when", "where", "why", "how", "all", "both",
  "each", "few", "more", "most", "other", "some", "such", "no", "nor",
  "not", "only", "own", "same", "so", "than", "too", "very", "just",
  "don", "now", "and", "but", "or", "if", "that", "this", "it", "its",
  "i", "me", "my", "we", "our", "you", "your", "he", "him", "his",
  "she", "her", "they", "them", "their", "what", "which", "who", "whom",
  "these", "those", "am", "up", "about", "also", "get", "got", "like",
  "think", "make", "know", "even", "new", "one", "two",
]);

// ---------------------------------------------------------------------------
// 1. Optimal Time Slots
// ---------------------------------------------------------------------------

/**
 * Determine the best posting hours for a user.
 * Uses their analytics engagement data when available (posted drafts with
 * timestamps), falls back to crypto Twitter peak defaults.
 */
export async function getOptimalTimeSlots(
  userId: string,
  timezone: string = "America/New_York",
): Promise<number[]> {
  try {
    // Fetch posted drafts with engagement data to find patterns
    const postedDrafts = await prisma.tweetDraft.findMany({
      where: {
        userId,
        status: "POSTED",
        actualEngagement: { not: null },
      },
      select: {
        createdAt: true,
        actualEngagement: true,
        scheduledAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    if (postedDrafts.length < 5) {
      return DEFAULT_PEAK_HOURS_UTC;
    }

    // Bucket engagement by hour-of-day (UTC)
    const hourBuckets: Map<number, { total: number; count: number }> = new Map();

    for (const draft of postedDrafts) {
      const postTime = draft.scheduledAt ?? draft.createdAt;
      const hour = postTime.getUTCHours();
      const existing = hourBuckets.get(hour) ?? { total: 0, count: 0 };
      existing.total += draft.actualEngagement ?? 0;
      existing.count += 1;
      hourBuckets.set(hour, existing);
    }

    // Compute average engagement per hour, sort descending
    const hourlyEngagement: EngagementByHour[] = [];
    for (const [hour, bucket] of hourBuckets) {
      hourlyEngagement.push({
        hour,
        avgEngagement: bucket.count > 0 ? bucket.total / bucket.count : 0,
        count: bucket.count,
      });
    }

    hourlyEngagement.sort((a, b) => b.avgEngagement - a.avgEngagement);

    // Take top hours (at least 6, at most 9) that have meaningful data
    const topHours = hourlyEngagement
      .filter((h) => h.count >= 2)
      .slice(0, 9)
      .map((h) => h.hour);

    return topHours.length >= 3 ? topHours : DEFAULT_PEAK_HOURS_UTC;
  } catch (err: any) {
    logger.warn({ err: err.message, userId }, "Failed to compute optimal time slots, using defaults");
    return DEFAULT_PEAK_HOURS_UTC;
  }
}

// ---------------------------------------------------------------------------
// 2. Topic Diversity — TF-IDF Keyword Extraction
// ---------------------------------------------------------------------------

/**
 * Extract keywords from text using TF-IDF-style scoring.
 * Returns top keywords sorted by score.
 */
export function extractKeywords(text: string, topN: number = 10): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));

  // Term frequency
  const tf: Map<string, number> = new Map();
  for (const word of words) {
    tf.set(word, (tf.get(word) ?? 0) + 1);
  }

  // Sort by frequency, return top N
  return [...tf.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([word]) => word);
}

/**
 * Compute similarity between two sets of keywords (Jaccard index).
 * Returns 0-1 where 1 = identical topics.
 */
export function topicSimilarity(keywordsA: string[], keywordsB: string[]): number {
  if (keywordsA.length === 0 || keywordsB.length === 0) return 0;

  const setA = new Set(keywordsA);
  const setB = new Set(keywordsB);

  let intersection = 0;
  for (const word of setA) {
    if (setB.has(word)) intersection++;
  }

  const union = new Set([...setA, ...setB]).size;
  return union > 0 ? intersection / union : 0;
}

/**
 * Reorder drafts so consecutive posts have maximal topic diversity.
 * Uses a greedy algorithm: pick the next draft that is least similar
 * to the previously selected one.
 */
export function diversifyOrder(drafts: DraftInput[]): DraftInput[] {
  if (drafts.length <= 2) return drafts;

  const keywordsMap = new Map<string, string[]>();
  for (const draft of drafts) {
    keywordsMap.set(draft.id, extractKeywords(draft.content));
  }

  const result: DraftInput[] = [];
  const remaining = new Set(drafts.map((d) => d.id));
  const draftMap = new Map(drafts.map((d) => [d.id, d]));

  // Start with the first draft (highest priority from scoring)
  const first = drafts[0];
  result.push(first);
  remaining.delete(first.id);

  while (remaining.size > 0) {
    const lastKeywords = keywordsMap.get(result[result.length - 1].id) ?? [];

    let bestId = "";
    let bestScore = Infinity;

    for (const id of remaining) {
      const candidateKeywords = keywordsMap.get(id) ?? [];
      const sim = topicSimilarity(lastKeywords, candidateKeywords);
      if (sim < bestScore) {
        bestScore = sim;
        bestId = id;
      }
    }

    if (bestId) {
      result.push(draftMap.get(bestId)!);
      remaining.delete(bestId);
    } else {
      // Shouldn't happen, but safety valve
      break;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// 3. Engagement Prediction via Voice Dimensions
// ---------------------------------------------------------------------------

/**
 * Score a draft based on how well its voice dimensions match the user's
 * historically high-engagement patterns (from VoiceDimensionInsight).
 *
 * Returns 0-100 where 100 = perfect match with best engagement patterns.
 */
export async function scoreVoiceEngagement(
  userId: string,
  voiceDimensions: Record<string, number> | null,
): Promise<{ score: number; reason: string }> {
  if (!voiceDimensions) {
    return { score: 50, reason: "No voice dimension data" };
  }

  try {
    const insight = await prisma.voiceDimensionInsight.findUnique({
      where: { userId },
    });

    if (!insight || !insight.dimensionScores) {
      return { score: 50, reason: "No engagement history yet" };
    }

    const dimScores = insight.dimensionScores as unknown as DimensionScore[];
    if (!Array.isArray(dimScores) || dimScores.length === 0) {
      return { score: 50, reason: "No engagement history yet" };
    }

    // For each dimension with a meaningful correlation, score how close this
    // draft's value is to the high-performer average
    let totalWeight = 0;
    let weightedScore = 0;
    const matchedDimensions: string[] = [];

    for (const ds of dimScores) {
      const absCorr = Math.abs(ds.correlation);
      if (absCorr < 0.15 || ds.impact === "neutral") continue;

      const draftValue = voiceDimensions[ds.dimension];
      if (draftValue == null) continue;

      const targetValue = ds.avgValueHighPerformers;
      // Score = 100 when exactly at target, 0 when 100 points away
      const distance = Math.abs(draftValue - targetValue);
      const dimScore = Math.max(0, 100 - distance);

      // Weight by correlation strength
      const weight = absCorr;
      weightedScore += dimScore * weight;
      totalWeight += weight;

      if (dimScore > 70) {
        matchedDimensions.push(ds.dimension);
      }
    }

    if (totalWeight === 0) {
      return { score: 50, reason: "No strong engagement patterns to match against" };
    }

    const finalScore = Math.round(weightedScore / totalWeight);

    let reason: string;
    if (matchedDimensions.length > 0) {
      const dimNames = matchedDimensions
        .slice(0, 3)
        .map((d) => d.replace(/([A-Z])/g, " $1").toLowerCase().trim())
        .join(", ");
      reason = `High voice-engagement match (${dimNames})`;
    } else if (finalScore > 60) {
      reason = "Moderate voice-engagement match";
    } else {
      reason = "Voice dimensions differ from high-engagement patterns";
    }

    return { score: finalScore, reason };
  } catch (err: any) {
    logger.warn({ err: err.message, userId }, "Failed to score voice engagement");
    return { score: 50, reason: "Could not compute voice match" };
  }
}

/**
 * Synchronous version for testing — takes insight data directly
 * instead of fetching from DB.
 */
export function scoreVoiceEngagementSync(
  voiceDimensions: Record<string, number> | null,
  dimScores: DimensionScore[] | null,
): { score: number; reason: string } {
  if (!voiceDimensions) {
    return { score: 50, reason: "No voice dimension data" };
  }

  if (!dimScores || dimScores.length === 0) {
    return { score: 50, reason: "No engagement history yet" };
  }

  let totalWeight = 0;
  let weightedScore = 0;
  const matchedDimensions: string[] = [];

  for (const ds of dimScores) {
    const absCorr = Math.abs(ds.correlation);
    if (absCorr < 0.15 || ds.impact === "neutral") continue;

    const draftValue = voiceDimensions[ds.dimension];
    if (draftValue == null) continue;

    const targetValue = ds.avgValueHighPerformers;
    const distance = Math.abs(draftValue - targetValue);
    const dimScore = Math.max(0, 100 - distance);

    const weight = absCorr;
    weightedScore += dimScore * weight;
    totalWeight += weight;

    if (dimScore > 70) {
      matchedDimensions.push(ds.dimension);
    }
  }

  if (totalWeight === 0) {
    return { score: 50, reason: "No strong engagement patterns to match against" };
  }

  const finalScore = Math.round(weightedScore / totalWeight);

  let reason: string;
  if (matchedDimensions.length > 0) {
    const dimNames = matchedDimensions
      .slice(0, 3)
      .map((d) => d.replace(/([A-Z])/g, " $1").toLowerCase().trim())
      .join(", ");
    reason = `High voice-engagement match (${dimNames})`;
  } else if (finalScore > 60) {
    reason = "Moderate voice-engagement match";
  } else {
    reason = "Voice dimensions differ from high-engagement patterns";
  }

  return { score: finalScore, reason };
}

// ---------------------------------------------------------------------------
// 4. Schedule Generation
// ---------------------------------------------------------------------------

/**
 * Compute a composite priority score for a draft (0-100).
 */
function computeDraftScore(draft: DraftInput, voiceScore: number): number {
  let score = 0;

  // Status weight (0-25)
  if (draft.status === "SCHEDULED") score += 25;
  else if (draft.status === "APPROVED") score += 15;
  else score += 5;

  // Confidence (0-20)
  if (draft.confidence != null) {
    score += draft.confidence * 20;
  }

  // Predicted engagement (0-20)
  if (draft.predictedEngagement != null) {
    score += Math.min(20, draft.predictedEngagement / 500);
  }

  // Voice engagement match (0-25)
  score += (voiceScore / 100) * 25;

  // Freshness — trending topics get urgency boost (0-10)
  const ageHours = (Date.now() - draft.createdAt.getTime()) / (1000 * 60 * 60);
  if (draft.sourceType === "TRENDING_TOPIC") {
    score += Math.max(0, 10 - ageHours * 2);
  } else {
    score += Math.max(0, 5 - ageHours * 0.1);
  }

  return Math.round(Math.min(100, score) * 10) / 10;
}

/**
 * Generate available time slots starting from `after`, using peak hours.
 */
function generateTimeSlots(
  peakHours: number[],
  count: number,
  after: Date = new Date(),
): Date[] {
  const slots: Date[] = [];
  const sortedHours = [...peakHours].sort((a, b) => a - b);

  // Start from the next available hour
  let cursor = new Date(after);
  cursor.setUTCMinutes(0, 0, 0);

  // Walk forward through days until we have enough slots
  let safety = 0;
  while (slots.length < count && safety < 200) {
    safety++;
    cursor.setUTCHours(cursor.getUTCHours() + 1);

    const hour = cursor.getUTCHours();
    if (!sortedHours.includes(hour)) continue;

    // Ensure minimum gap from last slot
    if (slots.length > 0) {
      const lastSlot = slots[slots.length - 1];
      const gapMs = cursor.getTime() - lastSlot.getTime();
      if (gapMs < MIN_POST_GAP_MINUTES * 60 * 1000) continue;
    }

    // Only future slots
    if (cursor.getTime() > after.getTime()) {
      slots.push(new Date(cursor));
    }
  }

  return slots;
}

/**
 * Primary entry point: generate a recommended schedule for a user's queued drafts.
 *
 * Fetches the user's DRAFT/APPROVED/SCHEDULED drafts, scores them,
 * orders them by topic diversity, and assigns optimal time slots.
 */
export async function generateSchedule(
  userId: string,
  drafts?: DraftInput[],
  timezone: string = "America/New_York",
): Promise<ScheduleResult> {
  // 1. Get drafts if not provided
  const draftList =
    drafts ??
    (await prisma.tweetDraft.findMany({
      where: {
        userId,
        status: { in: ["DRAFT", "APPROVED", "SCHEDULED"] },
      },
      orderBy: { createdAt: "desc" },
    }));

  if (draftList.length === 0) {
    return { slots: [], generatedAt: new Date().toISOString(), timezone };
  }

  // 2. Get optimal posting hours
  const peakHours = await getOptimalTimeSlots(userId, timezone);

  // 3. Score each draft for priority + voice engagement
  const scoredDrafts: Array<{
    draft: DraftInput;
    totalScore: number;
    voiceReason: string;
    reasons: string[];
  }> = [];

  for (const draft of draftList) {
    const voiceResult = await scoreVoiceEngagement(
      userId,
      draft.voiceDimensionsSnapshot as Record<string, number> | null,
    );
    const totalScore = computeDraftScore(draft as DraftInput, voiceResult.score);

    const reasons: string[] = [];

    // Build reason string
    if (draft.status === "SCHEDULED" && draft.scheduledAt) {
      reasons.push("Already scheduled");
    }
    if (draft.status === "APPROVED") {
      reasons.push("Approved and ready to post");
    }
    if (voiceResult.score > 70) {
      reasons.push(voiceResult.reason);
    }
    if (draft.confidence != null && draft.confidence > 0.8) {
      reasons.push("High confidence score");
    }
    if (draft.sourceType === "TRENDING_TOPIC") {
      const ageHours = (Date.now() - draft.createdAt.getTime()) / (1000 * 60 * 60);
      if (ageHours < 6) reasons.push("Trending topic — post soon for relevance");
    }

    if (reasons.length === 0) {
      reasons.push("Peak engagement window");
    }

    scoredDrafts.push({ draft: draft as DraftInput, totalScore, voiceReason: voiceResult.reason, reasons });
  }

  // 4. Sort by score (highest first), respecting manual sortOrder
  scoredDrafts.sort((a, b) => {
    if (a.draft.sortOrder != null && b.draft.sortOrder != null)
      return a.draft.sortOrder - b.draft.sortOrder;
    if (a.draft.sortOrder != null) return -1;
    if (b.draft.sortOrder != null) return 1;
    return b.totalScore - a.totalScore;
  });

  // 5. Apply topic diversity — reorder for variety
  const orderedDrafts = diversifyOrder(scoredDrafts.map((s) => s.draft));

  // Rebuild scored map after reorder
  const scoreMap = new Map(scoredDrafts.map((s) => [s.draft.id, s]));

  // 6. Generate time slots
  const now = new Date();
  const timeSlots = generateTimeSlots(peakHours, orderedDrafts.length, now);

  // 7. Assemble final schedule
  const slots: ScheduleSlot[] = orderedDrafts.map((draft, index) => {
    const scored = scoreMap.get(draft.id)!;
    const recommendedTime =
      draft.scheduledAt && draft.scheduledAt > now
        ? draft.scheduledAt.toISOString()
        : timeSlots[index]?.toISOString() ?? new Date(now.getTime() + (index + 1) * MIN_POST_GAP_MINUTES * 60 * 1000).toISOString();

    return {
      draftId: draft.id,
      recommendedTime,
      score: scored.totalScore,
      reason: scored.reasons.join(". "),
    };
  });

  return {
    slots,
    generatedAt: new Date().toISOString(),
    timezone,
  };
}

/**
 * Apply a generated schedule — sets scheduledAt on each draft.
 */
export async function applySchedule(
  userId: string,
  slots: Array<{ draftId: string; recommendedTime: string }>,
): Promise<{ applied: number; skipped: number }> {
  let applied = 0;
  let skipped = 0;

  for (const slot of slots) {
    try {
      const scheduledAt = new Date(slot.recommendedTime);
      if (scheduledAt <= new Date()) {
        skipped++;
        continue;
      }

      // Verify ownership
      const draft = await prisma.tweetDraft.findFirst({
        where: { id: slot.draftId, userId },
      });

      if (!draft) {
        skipped++;
        continue;
      }

      await prisma.tweetDraft.update({
        where: { id: slot.draftId },
        data: {
          scheduledAt,
          status: "SCHEDULED",
        },
      });
      applied++;
    } catch (err: any) {
      logger.warn({ err: err.message, draftId: slot.draftId }, "Failed to apply schedule slot");
      skipped++;
    }
  }

  // Log analytics
  if (applied > 0) {
    try {
      await prisma.analyticsEvent.create({
        data: {
          userId,
          type: "DRAFT_CREATED",
          metadata: { action: "schedule_applied", count: applied },
        },
      });
    } catch {
      // Non-critical
    }
  }

  return { applied, skipped };
}
