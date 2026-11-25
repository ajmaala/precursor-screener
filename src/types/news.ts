export interface NewsHeadline {
  headline: string;
  source: string;
  url: string;
  publishedAt: string; // ISO datetime
  /** Catalyst categories matched by keyword scan — see src/lib/news/keywords.ts. Empty if none matched. */
  tags: string[];
}
