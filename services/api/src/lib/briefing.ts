/**
 * Briefing generation engine — shared between on-demand API and scheduled delivery.
 */

import { prisma } from "./prisma";
import { logger } from "./logger";
import { withTimeout } from "./timeout";
import { routeCompletion } from "./providers/router";

const BRIEF_TYPE_PROMPTS: Record<string, { titlePrefix: string; focus: string }> = {
  morning: {
    titlePrefix: "Morning Brief",
    focus: "Generate a concise daily intelligence digest covering the latest developments.",
  },
  sector: {
    titlePrefix: "Sector Deep Dive",
    focus: "Generate a focused deep dive on one specific sector. Pick the most active sector from the topics list and go deep — on-chain metrics, protocol updates, governance votes, key figures.",
  },
  alpha: {
    titlePrefix: "Alpha Scan",
    focus: "Generate an alpha-focused scan. Find opportunities others are missing. Contrarian takes, undervalued narratives, emerging trends before they hit CT. Every bullet should be actionable.",
  },
  competitor: {
    titlePrefix: "Competitor Watch",
    focus: "Generate a competitor intelligence brief. What are the top CT accounts posting about? What narratives are gaining traction? What angles are underserved? Help the analyst find their unique take.",
  },
};

export interface GeneratedBriefing {
  id: string;
  userId: string;
  title: string;
  summary: string;
  sections: unknown;
  topics: string[];
  sources: string[];
  createdAt: Date;
}

export interface GenerateBriefingOptions {
  briefType?: "morning" | "sector" | "alpha" | "competitor";
  topics?: string[];
  sources?: string[];
}

/**
 * Generate and persist a briefing for a user.
 * Used by both the manual /generate endpoint and the scheduled cron.
 */
export async function generateBriefingForUser(
  userId: string,
  options: GenerateBriefingOptions = {},
): Promise<GeneratedBriefing> {
  const briefType = options.briefType ?? "morning";
  const typeConfig = BRIEF_TYPE_PROMPTS[briefType];

  const topics = options.topics ?? ["DeFi", "Macro"];
  const sources = options.sources ?? ["X/Twitter", "News"];

  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const systemPrompt = `You are Atlas's briefing engine for crypto analysts.
${typeConfig.focus}

Output JSON with this exact structure:
{
  "title": "${typeConfig.titlePrefix} — [Day, Month Date]",
  "summary": "2-3 sentence executive summary of what matters today",
  "sections": [
    {
      "heading": "Section name",
      "emoji": "single emoji",
      "bullets": ["bullet 1", "bullet 2", "bullet 3"]
    }
  ]
}

Rules:
- 3-5 sections max
- 2-4 bullets per section
- Each bullet under 30 words
- Be specific — name projects, protocols, people
- Include actionable intel ("watch for...", "key level at...")
- Contrarian takes welcome
- No fluff, no disclaimers`;

  const userMessage = `Generate a ${typeConfig.titlePrefix.toLowerCase()} for ${today}.
Topics: ${topics.join(", ")}
Sources: ${sources.join(", ")}

Make it specific and actionable. Include at least one contrarian take.`;

  const response = await withTimeout(
    routeCompletion({
      taskType: "research",
      maxTokens: 800,
      temperature: 0.7,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
    }),
    15_000,
    "briefing-generate",
  );

  let briefingData: { title: string; summary: string; sections: any[] };
  try {
    const jsonMatch = response.content.match(/\{[\s\S]*\}/);
    briefingData = JSON.parse(jsonMatch?.[0] ?? response.content);
  } catch {
    briefingData = {
      title: `Morning Brief — ${today}`,
      summary: response.content.slice(0, 200),
      sections: [{ heading: "Today's Intel", emoji: "📊", bullets: [response.content.slice(0, 100)] }],
    };
  }

  const briefing = await prisma.briefing.create({
    data: {
      userId,
      title: briefingData.title,
      summary: briefingData.summary,
      sections: briefingData.sections,
      topics,
      sources,
    },
  });

  logger.info(
    { userId, provider: response.provider, latencyMs: response.latencyMs },
    "Briefing generated",
  );

  return briefing as GeneratedBriefing;
}
