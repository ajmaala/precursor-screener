import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

const PAGES = [
  "",
  "/events",
  "/scanner",
  "/premarket-study",
  "/premarket-study/candidates",
  "/premarket-study/doubles",
  "/premarket-study/shape",
  "/catalyst-study",
];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((p) => ({ url: `${SITE_URL}${p}`, changeFrequency: "daily", priority: p === "" ? 1 : 0.7 }));
}
