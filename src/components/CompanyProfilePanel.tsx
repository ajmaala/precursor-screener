import type { CompanyProfile } from "@/types/company";
import { formatMarketCap } from "@/lib/format";

interface SectorMarketCap {
  total: number;
  knownCount: number;
  totalPeers: number;
}

export function CompanyProfilePanel({
  profile,
  sector,
  sectorMarketCap,
}: {
  profile: CompanyProfile | null;
  sector?: string;
  sectorMarketCap?: SectorMarketCap;
}) {
  if (!profile) {
    return <p className="text-sm text-neutral-600">Company profile unavailable right now.</p>;
  }

  return (
    <div className="space-y-2 text-sm max-w-2xl">
      {profile.description ? (
        <p className="text-neutral-300">{profile.description}</p>
      ) : (
        <p className="text-neutral-600">Description unavailable (no Wikipedia match found).</p>
      )}
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-500">
        {profile.industry && (
          <span>
            Industry: <span className="text-neutral-300">{profile.industry}</span>
          </span>
        )}
        {profile.marketCapitalization != null && (
          <span>
            Market cap:{" "}
            <span className="text-neutral-300">{formatMarketCap(profile.marketCapitalization)}</span>
          </span>
        )}
        {profile.ipoDate && (
          <span>
            IPO: <span className="text-neutral-300">{profile.ipoDate}</span>
          </span>
        )}
        {profile.website && (
          <a
            href={profile.website}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-400 hover:underline"
          >
            {profile.website.replace(/^https?:\/\//, "")}
          </a>
        )}
      </div>

      {sectorMarketCap && sectorMarketCap.knownCount > 0 && (
        <div className="text-xs text-neutral-500 pt-1">
          <span>
            {sector} sector market cap (this screener&apos;s universe only):{" "}
            <span className="text-neutral-300">{formatMarketCap(sectorMarketCap.total)}</span>
            {" "}across {sectorMarketCap.knownCount} of {sectorMarketCap.totalPeers} name
            {sectorMarketCap.totalPeers === 1 ? "" : "s"}
          </span>
          {sectorMarketCap.totalPeers === 1 && (
            <span className="text-neutral-600">
              {" "}
              — only one name tagged to this sector in the placeholder universe, so this is just
              {" "}{profile.name}&apos;s own market cap, not a real sector total.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
