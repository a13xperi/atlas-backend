import {
  extractKeywords,
  topicSimilarity,
  diversifyOrder,
  scoreVoiceEngagementSync,
} from "../../lib/scheduling";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDraft(overrides: Partial<{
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
}> = {}) {
  return {
    id: overrides.id ?? "draft-1",
    content: overrides.content ?? "Bitcoin hits new all-time high as institutional investors flock in",
    status: overrides.status ?? "DRAFT",
    confidence: overrides.confidence ?? 0.85,
    predictedEngagement: overrides.predictedEngagement ?? 1200,
    voiceDimensionsSnapshot: overrides.voiceDimensionsSnapshot ?? null,
    sourceType: overrides.sourceType ?? "ARTICLE",
    createdAt: overrides.createdAt ?? new Date(),
    scheduledAt: overrides.scheduledAt ?? null,
    sortOrder: overrides.sortOrder ?? null,
  };
}

// ---------------------------------------------------------------------------
// 1. Keyword Extraction
// ---------------------------------------------------------------------------

describe("extractKeywords", () => {
  it("should extract meaningful keywords, excluding stop words", () => {
    const text = "Bitcoin hits new all-time high as institutional investors pour money into the market";
    const keywords = extractKeywords(text);

    expect(keywords).toContain("bitcoin");
    expect(keywords).toContain("institutional");
    expect(keywords).toContain("investors");
    expect(keywords).toContain("market");
    expect(keywords).toContain("hits");
    // Stop words should be excluded
    expect(keywords).not.toContain("the");
    expect(keywords).not.toContain("as");
    expect(keywords).not.toContain("into");
  });

  it("should respect topN limit", () => {
    const text = "Bitcoin Ethereum Solana Cardano Polkadot Avalanche Cosmos Algorand Near Protocol Fantom Opera";
    const keywords = extractKeywords(text, 3);
    expect(keywords.length).toBeLessThanOrEqual(3);
  });

  it("should handle empty text", () => {
    const keywords = extractKeywords("");
    expect(keywords).toEqual([]);
  });

  it("should handle text with only stop words", () => {
    const keywords = extractKeywords("the and is are was were");
    expect(keywords).toEqual([]);
  });

  it("should rank repeated keywords higher", () => {
    const text = "Bitcoin Bitcoin Bitcoin Ethereum Ethereum Solana";
    const keywords = extractKeywords(text, 3);
    expect(keywords[0]).toBe("bitcoin");
    expect(keywords[1]).toBe("ethereum");
    expect(keywords[2]).toBe("solana");
  });
});

// ---------------------------------------------------------------------------
// 2. Topic Similarity
// ---------------------------------------------------------------------------

describe("topicSimilarity", () => {
  it("should return 1 for identical keyword sets", () => {
    const keywords = ["bitcoin", "ethereum", "defi"];
    expect(topicSimilarity(keywords, keywords)).toBe(1);
  });

  it("should return 0 for completely different keyword sets", () => {
    const a = ["bitcoin", "ethereum", "defi"];
    const b = ["nft", "art", "opensea"];
    expect(topicSimilarity(a, b)).toBe(0);
  });

  it("should return a value between 0 and 1 for partial overlap", () => {
    const a = ["bitcoin", "ethereum", "defi", "staking"];
    const b = ["bitcoin", "solana", "defi", "nft"];
    const sim = topicSimilarity(a, b);
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(1);
    // Intersection: bitcoin, defi = 2, Union: bitcoin, ethereum, defi, staking, solana, nft = 6
    expect(sim).toBeCloseTo(2 / 6);
  });

  it("should return 0 for empty arrays", () => {
    expect(topicSimilarity([], ["bitcoin"])).toBe(0);
    expect(topicSimilarity(["bitcoin"], [])).toBe(0);
    expect(topicSimilarity([], [])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Topic Diversity Ordering
// ---------------------------------------------------------------------------

describe("diversifyOrder", () => {
  it("should reorder drafts to minimize consecutive topic similarity", () => {
    const drafts = [
      makeDraft({ id: "btc-1", content: "Bitcoin price surges past resistance levels in strong rally" }),
      makeDraft({ id: "btc-2", content: "Bitcoin mining difficulty reaches all-time high as hashrate climbs" }),
      makeDraft({ id: "eth-1", content: "Ethereum staking yields drop as validator count increases" }),
      makeDraft({ id: "sol-1", content: "Solana NFT marketplace volume explodes with new collections" }),
    ];

    const reordered = diversifyOrder(drafts);

    // Should not have two bitcoin drafts back-to-back
    expect(reordered.length).toBe(4);

    // First should be btc-1 (input order preserved for first)
    expect(reordered[0].id).toBe("btc-1");

    // Second should NOT be btc-2 (similar topic)
    expect(reordered[1].id).not.toBe("btc-2");
  });

  it("should handle single draft", () => {
    const drafts = [makeDraft({ id: "solo" })];
    const reordered = diversifyOrder(drafts);
    expect(reordered.length).toBe(1);
    expect(reordered[0].id).toBe("solo");
  });

  it("should handle two drafts (no reordering needed)", () => {
    const drafts = [
      makeDraft({ id: "a", content: "Bitcoin" }),
      makeDraft({ id: "b", content: "Ethereum" }),
    ];
    const reordered = diversifyOrder(drafts);
    expect(reordered.length).toBe(2);
  });

  it("should return all drafts (no loss)", () => {
    const drafts = Array.from({ length: 10 }, (_, i) =>
      makeDraft({ id: `d-${i}`, content: `Unique topic ${i} about blockchain technology number ${i}` })
    );
    const reordered = diversifyOrder(drafts);
    expect(reordered.length).toBe(10);
    const ids = reordered.map((d) => d.id).sort();
    const originalIds = drafts.map((d) => d.id).sort();
    expect(ids).toEqual(originalIds);
  });
});

// ---------------------------------------------------------------------------
// 4. Voice Engagement Scoring
// ---------------------------------------------------------------------------

describe("scoreVoiceEngagementSync", () => {
  const sampleDimScores = [
    { dimension: "humor", correlation: 0.45, avgValueHighPerformers: 70, impact: "positive" as const },
    { dimension: "directness", correlation: 0.35, avgValueHighPerformers: 80, impact: "positive" as const },
    { dimension: "formality", correlation: -0.3, avgValueHighPerformers: 30, impact: "negative" as const },
    { dimension: "warmth", correlation: 0.1, avgValueHighPerformers: 50, impact: "neutral" as const },
  ];

  it("should return 50 when no voice dimensions provided", () => {
    const result = scoreVoiceEngagementSync(null, sampleDimScores);
    expect(result.score).toBe(50);
    expect(result.reason).toBe("No voice dimension data");
  });

  it("should return 50 when no insight data available", () => {
    const result = scoreVoiceEngagementSync({ humor: 70 }, null);
    expect(result.score).toBe(50);
    expect(result.reason).toBe("No engagement history yet");
  });

  it("should score high when dimensions match high-performer averages", () => {
    const voiceDims = {
      humor: 70,
      directness: 80,
      formality: 30,
    };
    const result = scoreVoiceEngagementSync(voiceDims, sampleDimScores);
    expect(result.score).toBeGreaterThan(80);
    expect(result.reason).toContain("High voice-engagement match");
  });

  it("should score lower when dimensions are far from high-performer averages", () => {
    const voiceDims = {
      humor: 10, // target: 70 -> 60 points away
      directness: 20, // target: 80 -> 60 points away
      formality: 90, // target: 30 -> 60 points away
    };
    const result = scoreVoiceEngagementSync(voiceDims, sampleDimScores);
    expect(result.score).toBeLessThan(50);
  });

  it("should ignore neutral-impact dimensions", () => {
    const voiceDims = { warmth: 100 }; // Only neutral dimension
    const result = scoreVoiceEngagementSync(voiceDims, sampleDimScores);
    expect(result.score).toBe(50);
    expect(result.reason).toBe("No strong engagement patterns to match against");
  });

  it("should weight dimensions by correlation strength", () => {
    // humor has 0.45 correlation, directness has 0.35
    // If humor matches perfectly but directness doesn't, score should be pulled toward humor
    const goodHumor = { humor: 70, directness: 20 };
    const goodDirectness = { humor: 10, directness: 80 };

    const scoreHumor = scoreVoiceEngagementSync(goodHumor, sampleDimScores);
    const scoreDirect = scoreVoiceEngagementSync(goodDirectness, sampleDimScores);

    // Both should differ from 50, showing the weighting matters
    expect(scoreHumor.score).not.toBe(scoreDirect.score);
  });
});

// ---------------------------------------------------------------------------
// Integration-like tests (without DB)
// ---------------------------------------------------------------------------

describe("full pipeline (unit-level)", () => {
  it("should extract, compare, and reorder a realistic draft set", () => {
    const drafts = [
      makeDraft({ id: "1", content: "The latest DeFi protocol on Ethereum offers 15% APY on staking with innovative tokenomics" }),
      makeDraft({ id: "2", content: "DeFi yields on Ethereum mainnet continue to drop as more capital enters staking pools" }),
      makeDraft({ id: "3", content: "Bitcoin mining companies report record profits in Q3 as BTC price holds above 100k" }),
      makeDraft({ id: "4", content: "NFT marketplace OpenSea launches new creator tools for digital art collections" }),
      makeDraft({ id: "5", content: "Ethereum Layer 2 solutions see surge in TVL as gas fees remain high on mainnet" }),
    ];

    // Extract keywords for each
    const kw = drafts.map((d) => ({
      id: d.id,
      keywords: extractKeywords(d.content),
    }));

    // Drafts 1 and 2 should be most similar (both DeFi/Ethereum/staking)
    const sim12 = topicSimilarity(kw[0].keywords, kw[1].keywords);
    const sim13 = topicSimilarity(kw[0].keywords, kw[2].keywords);
    expect(sim12).toBeGreaterThan(sim13);

    // Diversify should separate the two DeFi drafts
    const reordered = diversifyOrder(drafts);
    const reorderedIds = reordered.map((d) => d.id);

    // Find positions of DeFi drafts
    const pos1 = reorderedIds.indexOf("1");
    const pos2 = reorderedIds.indexOf("2");
    // They should not be adjacent
    expect(Math.abs(pos1 - pos2)).toBeGreaterThan(1);
  });
});
