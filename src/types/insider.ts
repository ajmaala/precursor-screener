export interface InsiderRole {
  title: string; // e.g. "CEO", "Director", "10% Owner" — real data from the SEC Form 4 itself
  isDirector: boolean;
  isOfficer: boolean;
  isTenPercentOwner: boolean;
}

export interface InsiderTransaction {
  name: string;
  transactionDate: string; // ISO date
  filingDate: string; // ISO date — when the Form 4 was actually filed (can lag transactionDate by up to 2 business days, sometimes longer)
  transactionCode: string; // SEC Form 4 code: P = open-market purchase, S = sale, A = award/grant (often routine vesting, not discretionary), M = option exercise, etc.
  shares: number; // absolute share count after the transaction
  change: number; // signed change in shares from this transaction
  price: number | null;
  accessionId: string; // SEC accession number — used to look up the real filing for role/title
  role?: InsiderRole | null;
}

export interface InsiderSentimentMonth {
  year: number;
  month: number;
  change: number; // net shares bought/sold by insiders that month
  mspr: number; // Monthly Share Purchase Ratio, Finnhub's own metric, roughly -100..100
}
