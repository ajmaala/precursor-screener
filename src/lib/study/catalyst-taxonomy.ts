/**
 * Catalyst taxonomy for the health-stock catalyst study. Deterministic regex rules (no ML),
 * applied to an article's headline and to its cleaned lede. Starts from the reasons in
 * src/lib/news/signal.ts and splits the broad ones apart (e.g. "Positive trial/clinical data"
 * becomes topline-met vs. conference presentation vs. other positive data) so the study can
 * tell which flavours of good-sounding news actually precede a boom.
 */

export type Polarity = "bull" | "bear" | "neutral";

export interface CatalystCategory {
  id: string;
  label: string;
  polarity: Polarity;
  /** Any match tags the article. */
  patterns: RegExp[];
  /** Any match vetoes the tag (e.g. "seeks FDA approval" is not an approval). */
  unless?: RegExp[];
  /** Match the headline only: phrases that are routine background inside article bodies. */
  headlineOnly?: boolean;
}

const BIG_PHARMA =
  "pfizer|merck|novartis|roche|genentech|astrazeneca|sanofi|gsk|glaxosmithkline|eli lilly|lilly|abbvie|bristol[- ]myers|bms|johnson & johnson|j&j|janssen|amgen|gilead|novo nordisk|bayer|takeda|boehringer|regeneron|biogen|vertex|astellas|daiichi|eisai|otsuka|teva|moderna|biontech|csl|ucb|ipsen|servier|jazz|incyte|alexion|medtronic|abbott|stryker|boston scientific|baxter|becton|siemens healthineers|ge healthcare|philips|zimmer";

export const BIG_PHARMA_RE = new RegExp(`\\b(?:${BIG_PHARMA})\\b`, "i");

export const CATEGORIES: CatalystCategory[] = [
  // ---- Regulatory ----
  {
    id: "fda_approval",
    label: "FDA approval",
    polarity: "bull",
    patterns: [
      /\bfda (?:grants? |has )?(?:full |accelerated |traditional )?approv(?:al|es|ed)\b/i,
      /\bapprov(?:al|es|ed) (?:by|from) (?:the )?(?:u\.s\. )?(?:fda|food and drug)/i,
      /\breceives? (?:u\.s\. )?(?:fda )?(?:full |accelerated )?approval\b/i,
      /\b(?:fda|u\.s\.) approval (?:of|for)\b/i,
      /\bwins? (?:fda )?approval\b/i,
    ],
    unless: [/\b(?:seek|seeks|seeking|path to|pathway to|toward|towards|potential|plans? to|support(?:s|ing)?|submit|submits|ahead of|pending|expected|could|would|for approval|in support of|provisional)\b/i],
    headlineOnly: true,
  },
  {
    id: "ex_us_approval",
    label: "Non-US approval / CHMP opinion",
    polarity: "bull",
    patterns: [
      /\b(?:chmp|ema) (?:positive )?opinion\b/i,
      /\bpositive (?:chmp )?opinion\b/i,
      /\b(?:european commission|ec|health canada|nmpa|pmda|mhra|tga|anvisa|cofepris) (?:grants |has )?(?:approv|authoriz|authoris)/i,
      /\b(?:provisional|conditional|marketing) (?:approval|authori[sz]ation)\b/i,
      /\bapprov(?:al|ed) in (?:the )?(?:eu|europe|china|japan|canada|uk|australia|brazil|india|korea)\b/i,
      /\bapprov(?:al|ed|es)\b.{0,60}\b(?:canad\w*|europe\w*|eu|china|chinese|japan\w*|uk|australia\w*|brazil\w*|india\w*|korea\w*|mena|bahamas)\b/i,
    ],
    unless: [/\b(?:seek|seeks|seeking|submit\w*|plans? to|pending|expected)\b/i],
    headlineOnly: true,
  },
  {
    id: "device_clearance",
    label: "FDA 510(k)/De Novo clearance, CE mark",
    polarity: "bull",
    patterns: [/\b510\s?\(k\)/i, /\bfda clear(?:ance|s|ed)\b/i, /\bde novo\b/i, /\bce mark/i, /\bcleared by (?:the )?fda\b/i],
    unless: [/\bind\b/i, /\bclears? (?:the )?(?:ind|investigational new drug)/i],
    headlineOnly: true,
  },
  {
    id: "fda_designation",
    label: "FDA designation (BTD/Fast Track/Orphan/RMAT)",
    polarity: "bull",
    patterns: [
      /\bbreakthrough (?:therapy|device)\b/i,
      /\bfast track\b/i,
      /\borphan (?:drug )?designation\b/i,
      /\brare pediatric disease\b/i,
      /\brmat\b/i,
      /\bpriority review\b/i,
      /\bprime (?:designation|eligibility)\b/i,
      /\bqidp\b/i,
    ],
    headlineOnly: true,
  },
  {
    id: "filing_milestone",
    label: "NDA/BLA submission, FDA acceptance, PDUFA date",
    polarity: "bull",
    patterns: [
      /\b(?:submits?|submitted|submission of|files?|filed|completes?) (?:(?:its|an?|the|rolling|final) )*(?:supplemental )?(?:nda|bla|pma|maa|snda|sbla|new drug application|biologics license application|premarket approval)/i,
      /\b(?:nda|bla|pma|maa|snda|sbla)\b.{0,40}\b(?:submission|submitted|accept(?:ed|ance)|filing)\b/i,
      /\bfda accept(?:s|ed|ance)\b/i,
      /\baccepted for (?:filing|review|substantive review)\b/i,
      /\bpdufa\b/i,
      /\brolling submission\b/i,
    ],
    headlineOnly: true,
  },
  {
    id: "fda_feedback",
    label: "FDA meeting / alignment / feedback",
    polarity: "bull",
    patterns: [
      /\b(?:type [abc]|end[- ]of[- ]phase (?:2|ii)|pre-?(?:nda|bla|ind)) meeting\b/i,
      /\b(?:alignment|agreement|aligns?|agrees?) (?:with|from) (?:the )?fda\b/i,
      /\bfda (?:feedback|guidance|minutes|agrees|aligns)\b/i,
      /\bspecial protocol assessment\b/i,
      /\bclear (?:regulatory )?path(?:way)? (?:to|for) approval\b/i,
    ],
    headlineOnly: true,
  },
  {
    id: "ind_clearance",
    label: "IND / CTA clearance",
    polarity: "bull",
    patterns: [/\bind (?:clearance|cleared|application cleared|is cleared)\b/i, /\bclears? (?:the )?(?:company's )?(?:ind|investigational new drug)/i, /\bcta (?:approval|authori[sz]ation)\b/i, /\bfda (?:lifts|removes) (?:partial )?clinical hold\b/i],
    headlineOnly: true,
  },
  // ---- Clinical data ----
  {
    id: "topline_positive",
    label: "Topline: met primary endpoint / stat-sig",
    polarity: "bull",
    patterns: [
      /\b(?:met|meets|achieved|achieves|hit|hits|meeting) (?:(?:its|the|all|both|key|co-?) )*(?:primary|secondary)(?: and secondary)? (?:efficacy )?end ?points?\b/i,
      /\bpositive (?:top-?line|pivotal|phase (?:2b?|3|iii|ii))\b/i,
      /\bstatistically significant\b/i,
      /\btop-?line (?:results|data)\b.{0,60}\b(?:positive|met|meets|significant|success)/i,
    ],
    unless: [/\b(?:did not|didn't|fail(?:s|ed)? to|not statistically|miss(?:es|ed)?)\b/i],
  },
  {
    id: "data_positive_other",
    label: "Other positive / interim data",
    polarity: "bull",
    patterns: [
      /\bpositive (?:interim |preliminary |initial |early |new |long-term |final |clinical |preclinical )?(?:data|results|readout|findings|outcomes?)\b/i,
      /\b(?:encouraging|promising|favorable|compelling|robust|durable|strong) (?:interim |preliminary |initial |early |new |clinical )?(?:data|results|efficacy|responses?|activity|survival)\b/i,
      /\b(?:shows?|showed|demonstrates?|demonstrated|reports?) (?:clinical )?(?:benefit|efficacy|improvement|reduction|tumor shrinkage|responses?)\b/i,
      /\bcomplete (?:remission|responses?)\b(?! letter)/i,
    ],
    unless: [/\bcomplete response letter\b/i, /\b(?:did not|fail(?:s|ed)? to|miss(?:es|ed)?)\b/i],
    headlineOnly: true,
  },
  {
    id: "data_presentation",
    label: "Presents data at a scientific meeting / publication",
    polarity: "bull",
    patterns: [
      /\b(?:present(?:s|ed|ing|ation|ations)?|poster|abstracts?|oral presentation|late-breaking)\b.{0,80}\b(?:data|results|findings)\b/i,
      /\b(?:data|results|findings)\b.{0,80}\b(?:presented|to be presented|presentation|poster|abstract)\b/i,
      /\b(?:asco|ash|esmo|aacr|sitc|easl|aasld|ada|ean|aan|ctad|aao|arvo|acr|eular|ers|ats|idweek|chest|accp|isth|ascpt|world sleep|aes|ses|sabcs)\b/i,
      /\bpublish(?:es|ed)? (?:in|data in)\b/i,
      /\b(?:peer-reviewed|journal article)\b/i,
      /\bpublication (?:in|of)\b/i,
    ],
    unless: [/\binvestor\b/i, /\bhealthcare conference\b/i, /\bfireside\b/i],
    headlineOnly: true,
  },
  {
    id: "data_readout",
    label: "Data/results announced (no positive wording)",
    polarity: "neutral",
    patterns: [
      /\b(?:phase (?:1|2|3|i|ii|iii)\w*|clinical|trial|study|top-?line|interim|pivotal|registrational|preclinical)\b.{0,30}\b(?:results|data|readout)\b/i,
      /\b(?:results|data|readout) (?:from|of) (?:the |its )?(?:phase|clinical|trial|study|pivotal)/i,
    ],
    unless: [/\b(?:financial|quarter|earnings|fiscal)\b/i, /\b(?:to present|will present|presentation|poster|abstract)\b/i],
    headlineOnly: true,
  },
  {
    id: "trial_progress",
    label: "Trial progress (first patient dosed, enrollment, initiation)",
    polarity: "bull",
    patterns: [
      /\b(?:doses?|dosed|dosing) (?:the )?first (?:patient|participant|subject|cohort)/i,
      /\bfirst (?:patient|participant|subject)s? (?:dosed|enrolled|randomized|treated)\b/i,
      /\b(?:completes?|completed|completion of) (?:patient )?(?:enrollment|recruitment|dosing)\b/i,
      /\b(?:initiates?|initiated|initiation of|launches|begins|starts|commences) (?:a |its |the )?(?:pivotal |registrational |global )?(?:phase|clinical|trial|study)\b/i,
      /\bnational institutes?\b.{0,40}\binitiat/i,
      /\bnih initiates\b/i,
    ],
    headlineOnly: true,
  },
  // ---- Corporate ----
  {
    id: "buyout_target",
    label: "Buyout / takeover of the company (premium)",
    polarity: "bull",
    patterns: [
      /\b(?:to be acquired|agrees? to be acquired|acquired by|being acquired)\b/i,
      /\btender offer\b/i,
      /\b(?:go|take)[- ]private\b/i,
      /\bper share in cash\b/i,
      /\b(?:buyout|takeover)\b/i,
      /\b(?:unsolicited|non-?binding|acquisition) (?:proposal|offer|bid)\b/i,
      /\b(?:proposal|offer|bid) to acquire\b/i,
    ],
    unless: [/\binvestigat/i, /\bshareholder alert\b/i, /\bhalper|ademi|brodsky|monteverde|kahn swick|rowley\b/i],
    headlineOnly: true,
  },
  {
    id: "stake_investment",
    label: "Strategic / activist stake or equity investment",
    polarity: "bull",
    patterns: [/\b\d+(?:\.\d+)?% stake\b/i, /\b(?:acquires?|takes?|buys?|discloses?|builds?) (?:a )?(?:\S+ )?stake\b/i, /\bstrategic (?:equity )?investment\b/i, /\b13d\b/i],
    headlineOnly: true,
  },
  {
    id: "merger_other",
    label: "Merger / reverse merger / business combination",
    polarity: "neutral",
    patterns: [/\breverse merger\b/i, /\bmerger agreement\b/i, /\bbusiness combination\b/i, /\bmerge with\b/i, /\bto merge\b/i, /\ball-stock merger\b/i],
    unless: [/\binvestigat/i, /\bshareholder alert\b/i],
    headlineOnly: true,
  },
  {
    id: "acquirer",
    label: "Company acquires something",
    polarity: "neutral",
    patterns: [/\b(?:acquires?|to acquire|completes acquisition of|acquisition of|agrees to acquire|buys)\b/i],
    unless: [/\bacquired by\b/i, /\bto be acquired\b/i, /\bshares?\b.{0,20}\bbuys?\b/i, /\bbuys? (?:shares|stake|\d)/i, /\bstake\b/i],
    headlineOnly: true,
  },
  {
    id: "strategic_review",
    label: "Strategic review / alternatives",
    polarity: "neutral",
    patterns: [/\bstrategic (?:alternatives|review|options|process)\b/i, /\bexplor(?:e|es|ing) (?:a )?(?:sale|strategic)\b/i],
    headlineOnly: true,
  },
  {
    id: "licensing_bigpharma",
    label: "Licensing/partnership with big pharma / medtech",
    polarity: "bull",
    patterns: [
      new RegExp(`\\b(?:license|licensing|licenses|collaborat\\w*|partner\\w*|agreement|alliance|option|co-develop\\w*|deal)\\b.{0,80}\\b(?:${BIG_PHARMA})\\b`, "i"),
      new RegExp(`\\b(?:${BIG_PHARMA})\\b.{0,80}\\b(?:license|licensing|licenses|collaborat\\w*|partner\\w*|agreement|alliance|option|co-develop\\w*|deal)\\b`, "i"),
    ],
    unless: [/\bacquired by\b/i, /\bclinical (?:trial )?supply\b/i],
    headlineOnly: true,
  },
  {
    id: "licensing_other",
    label: "Licensing / partnership / collaboration (other)",
    polarity: "bull",
    patterns: [
      /\b(?:license|licensing|sublicense) (?:agreement|deal|option)\b/i,
      /\bexclusive (?:license|rights|distribution)\b/i,
      /\blicenses?\b.{0,60}\b(?:to|from|rights)\b/i,
      /\b(?:collaboration|partnership|co-development|co-promotion|strategic alliance|joint venture|distribution agreement|commercialization agreement|term sheet)\b/i,
      /\bupfront (?:payment|cash)\b/i,
      /\bmilestone payments?\b/i,
      /\bpartners? with\b/i,
    ],
    headlineOnly: true,
  },
  {
    id: "contract_gov",
    label: "Contract / government award / order",
    polarity: "bull",
    patterns: [
      /\bbarda\b/i,
      /\b(?:department of defense|dod|u\.s\. army|u\.s\. navy|darpa|hhs|cdc|aspr|department of veterans|va contract|project nextgen)\b/i,
      /\b(?:awarded|wins?|secures?|receives?) (?:a |an |\$[\d.,]+\s*(?:million|m|billion|b)? )?(?:contract|order|purchase order|tender)\b/i,
      /\bcontract (?:award|valued|worth)\b/i,
      /\b(?:supply|purchase|procurement) (?:agreement|order|contract)\b/i,
    ],
    unless: [/\bclinical (?:trial )?supply\b/i],
    headlineOnly: true,
  },
  {
    id: "grant_funding",
    label: "Grant / non-dilutive funding",
    polarity: "bull",
    patterns: [
      /\b(?:awarded|receives?|received|secures?|wins?) (?:an? )?(?:\$[\d.,]+\s*(?:million|m|k)? )?(?:(?:nih|sbir|federal|research|cprit|cirm|foundation) )?grant\b/i,
      /\bgrant (?:award|funding|from)\b/i,
      /\bnon-dilutive\b/i,
      /\b(?:cprit|cirm|sbir)\b/i,
      /\bfunding from (?:the )?(?:nih|barda|carb-x|gates|cepi|wellcome|darpa|dod|department)/i,
    ],
    unless: [/\binducement grants?\b/i, /\bgrants? of (?:options|rsus|equity|stock)\b/i, /\bfda grants\b/i, /\bgrants? (?:fast|orphan|breakthrough|approval|priority|rmat|accelerated)\b/i],
    headlineOnly: true,
  },
  {
    id: "debt_financing",
    label: "Debt / royalty financing (non-equity)",
    polarity: "bull",
    patterns: [/\b(?:credit facility|term loan|loan agreement|debt financing|royalty (?:financing|monetization|purchase agreement)|synthetic royalty|revenue interest)\b/i],
    unless: [/\bconvertible\b/i],
    headlineOnly: true,
  },
  // ---- Financial results / street ----
  {
    id: "earnings_beat",
    label: "Earnings beat / record revenue / guidance raised",
    polarity: "bull",
    patterns: [
      /\b(?:beats?|tops?|exceeds?|surpass(?:es)?) (?:(?:analyst|consensus|wall street|revenue|earnings|eps) )*(?:estimates|expectations|consensus|forecasts)\b/i,
      /\brecord (?:quarterly |annual |full[- ]year )?(?:revenue|sales|quarter)\b/i,
      /\b(?:raises?|raised|increases?|boosts?|lifts?) (?:(?:its|full[- ]year|fy\s?\d*|annual|\d{4}) )*(?:revenue )?(?:guidance|outlook|forecast)\b/i,
      /\brevenue (?:grows?|growth|up|increases?|rises?)\b.{0,15}\d{2,3}%/i,
    ],
    headlineOnly: true,
  },
  {
    id: "earnings_report",
    label: "Earnings report (routine)",
    polarity: "neutral",
    patterns: [/\b(?:first|second|third|fourth|q[1-4]|full[- ]year|fiscal) (?:quarter )?(?:\d{4} )?(?:financial )?(?:results|earnings)\b/i, /\breports? (?:q[1-4]|quarterly|financial)\b/i],
    headlineOnly: true,
  },
  {
    id: "analyst_bull",
    label: "Analyst upgrade / initiation with Buy / PT raised",
    polarity: "bull",
    patterns: [/\bupgrade[sd]?\b/i, /\binitiat\w* (?:coverage )?(?:on \S+ )?(?:with|at) (?:a )?(?:buy|outperform|overweight|strong buy)/i, /\b(?:raises?|raised|boosts?|lifts?) (?:\S+ )?price target\b/i],
    headlineOnly: true,
  },
  {
    id: "analyst_reiterate",
    label: "Analyst maintains / reiterates rating",
    polarity: "neutral",
    patterns: [/\b(?:maintains?|reiterates?|keeps?|affirms?) (?:\S+ )?(?:buy|outperform|overweight|neutral|hold|rating)/i, /\badjusts? price target\b/i],
    headlineOnly: true,
  },
  // ---- Themes / mechanics ----
  {
    id: "reverse_split",
    label: "Reverse stock split",
    polarity: "neutral",
    patterns: [/\breverse (?:stock )?split\b/i, /\bshare consolidation\b/i],
    headlineOnly: true,
  },
  {
    id: "crypto_pivot",
    label: "Crypto / digital-asset treasury pivot",
    polarity: "bull",
    patterns: [/\b(?:bitcoin|crypto\w*|digital assets?|blockchain|ethereum|solana|stablecoin|tokeni[sz]\w*|web3|\$?(?:btc|eth|sol|xrp|bnb|hype|trx))\b/i],
    headlineOnly: true,
  },
  {
    id: "ai_theme",
    label: "AI theme",
    polarity: "bull",
    patterns: [/\b(?:ai|artificial intelligence|machine learning|ai-powered|ai-driven|agentic|llm)\b/i],
    headlineOnly: true,
  },
  {
    id: "short_squeeze",
    label: "Short-squeeze chatter",
    polarity: "bull",
    patterns: [/\bshort (?:squeeze|interest|sellers?)\b/i],
    headlineOnly: true,
  },
  {
    id: "insider_buy",
    label: "Insider buying",
    polarity: "bull",
    patterns: [/\b(?:ceo|cfo|director|chair\w*|insider|officer|president|founder|executive)\b.{0,40}\b(?:buys?|bought|purchases?|purchased|acquires?)\b.{0,30}\bshares?\b/i, /\binsider buying\b/i],
    headlineOnly: true,
  },
  {
    id: "buyback",
    label: "Buyback",
    polarity: "bull",
    patterns: [/\b(?:share|stock) (?:repurchase|buyback)\b/i, /\bbuyback\b/i, /\brepurchase program\b/i],
    headlineOnly: true,
  },
  {
    id: "compliance_regained",
    label: "Regains listing compliance",
    polarity: "bull",
    patterns: [/\bregains? (?:nasdaq |nyse )?(?:listing )?compliance\b/i],
    headlineOnly: true,
  },
  {
    id: "reimbursement",
    label: "Reimbursement / CMS / coverage",
    polarity: "bull",
    patterns: [/\b(?:cms|medicare|medicaid|reimbursement|cpt code|payer coverage|coverage decision|ntap|tcet)\b/i],
    headlineOnly: true,
  },
  {
    id: "patent",
    label: "Patent",
    polarity: "bull",
    patterns: [/\bpatents?\b/i],
    unless: [/\binfring/i, /\blos(?:es|t) (?:key )?(?:\S+ )?patent/i, /\binvalidat/i],
    headlineOnly: true,
  },
  {
    id: "product_launch",
    label: "Product / commercial launch",
    polarity: "bull",
    patterns: [/\b(?:commercial launch|launches|launched|now available|first commercial|begins shipping|first sales?)\b/i],
    unless: [/\b(?:offering|registered direct|placement|financing|archive|website)\b/i],
    headlineOnly: true,
  },
  {
    id: "investor_conference",
    label: "Investor-conference participation",
    polarity: "neutral",
    patterns: [/\b(?:investor|healthcare|growth|bank|securities) conferences?\b/i, /\bfireside chat\b/i, /\bto participate in\b/i, /\bkol (?:event|webinar)\b/i, /\binvestor (?:day|event|webinar)\b/i],
    headlineOnly: true,
  },
  // ---- Bearish ----
  {
    id: "offering",
    label: "Share offering / dilutive financing",
    polarity: "bear",
    patterns: [
      /\b(?:public|registered direct|underwritten|secondary|follow-on|best[- ]efforts|confidentially marketed) offering\b/i,
      /\bprivate placement\b/i,
      /\bpric(?:es|ed|ing)\b.{0,60}\b(?:offering|placement|notes)\b/i,
      /\b(?:at-the-market|atm (?:program|offering|facility)|equity line|equity purchase agreement|securities purchase agreement|standby equity)\b/i,
      /\bwarrant (?:inducement|exercise)\b/i,
      /\bconvertible (?:senior )?(?:notes|debentures|preferred)\b/i,
      /\bpipe (?:financing|investment)\b/i,
      /\b(?:announces?|closes?|closing of|completes?)\b.{0,40}\$[\d.,]+\s*(?:million|m)\b.{0,30}\b(?:offering|financing|placement|raise)\b/i,
      /\bproposed offering\b/i,
      /\bsell (?:up to )?\$[\d.,]+\s*(?:million|billion|m|b)?\b.{0,30}\b(?:securities|shares|common stock|stock)\b/i,
      /\bstock offering\b/i,
    ],
    unless: [/\binitial public offering\b(?!.*\bpric)/i, /\b(?:repay\w*|redeem\w*|redemption|retire[sd]?|extinguish\w*|withdraw\w*|terminat\w*|cancel\w*)\b/i],
    headlineOnly: true,
  },
  // Sub-types of "offering" (an article tagged with one of these is also tagged "offering").
  {
    id: "offering_pipe",
    label: "Offering: private placement / PIPE",
    polarity: "neutral",
    patterns: [/\bprivate placement\b/i, /\bpipe (?:financing|investment)\b/i, /\bclosing of pipe\b/i, /\bstrategic (?:equity )?financing\b/i],
    unless: [/\b(?:repay\w*|redeem\w*|withdraw\w*|terminat\w*|cancel\w*)\b/i],
    headlineOnly: true,
  },
  {
    id: "offering_public",
    label: "Offering: public / registered direct / ATM / warrants",
    polarity: "bear",
    patterns: [
      /\b(?:public|registered direct|underwritten|secondary|follow-on|best[- ]efforts|confidentially marketed|proposed) offering\b/i,
      /\b(?:at-the-market|atm (?:program|offering|facility)|equity line|standby equity|equity purchase agreement)\b/i,
      /\bwarrant (?:inducement|exercise)\b/i,
    ],
    unless: [/\binitial public offering\b(?!.*\bpric)/i, /\b(?:repay\w*|redeem\w*|withdraw\w*|terminat\w*|cancel\w*)\b/i],
    headlineOnly: true,
  },
  {
    id: "shelf",
    label: "Shelf registration (S-3/S-1)",
    polarity: "bear",
    patterns: [/\bshelf (?:registration|offering)\b/i, /\bform s-[13]\b/i, /\bs-3\b/i, /\bmixed shelf\b/i],
    headlineOnly: true,
  },
  {
    id: "clinical_setback",
    label: "Clinical / regulatory setback (CRL, failed endpoint, hold)",
    polarity: "bear",
    patterns: [
      /\bcomplete response letter\b/i,
      /\bcrl\b/i,
      /\b(?:did not|didn't|fail(?:s|ed)? to|miss(?:es|ed)?) (?:meet |achieve )?(?:(?:its|the) )?(?:primary|secondary)? ?end ?points?\b/i,
      /\bnot statistically significant\b/i,
      /\bclinical hold\b(?!.{0,20}\blift)/i,
      /\b(?:discontinu\w*|halts?|halted|terminat\w*|stops?|deprioritiz\w*) (?:the |its |a )?(?:\S+ )?(?:program|trial|study|development)\b/i,
      /\brefus(?:e|al) to file\b/i,
      /\bfda (?:rejects|declines)\b/i,
    ],
    unless: [/\blifts? (?:the |partial )?clinical hold\b/i],
    headlineOnly: true,
  },
  {
    id: "delisting",
    label: "Listing deficiency / delisting notice",
    polarity: "bear",
    patterns: [/\bdelist\w*\b/i, /\bdeficiency\b/i, /\bnon-?compliance\b/i, /\bminimum bid\b/i, /\bnasdaq (?:notification|notice|letter)\b/i, /\bnyse (?:notification|notice|letter)\b/i],
    unless: [/\bregains?\b/i],
    headlineOnly: true,
  },
  {
    id: "bankruptcy",
    label: "Bankruptcy / going concern / wind-down",
    polarity: "bear",
    patterns: [/\bbankruptcy\b/i, /\bchapter (?:11|7)\b/i, /\bgoing[- ]concern\b/i, /\bwind[- ]down\b/i, /\bliquidat\w*\b/i, /\binsolven\w*\b/i],
    headlineOnly: true,
  },
  {
    id: "earnings_miss",
    label: "Earnings miss / guidance cut",
    polarity: "bear",
    patterns: [/\bmiss(?:es|ed)? (?:(?:analyst|consensus|revenue|earnings|eps) )*(?:estimates|expectations|consensus)\b/i, /\b(?:cuts?|lowers?|lowered|reduces?|withdraws?|slashes?) (?:(?:its|full[- ]year|fy\s?\d*|annual|\d{4}) )*(?:revenue )?(?:guidance|outlook|forecast)\b/i, /\bbelow (?:analyst |consensus )?(?:estimates|expectations)\b/i],
    headlineOnly: true,
  },
  {
    id: "legal_lawfirm",
    label: "Legal / law-firm 'investigation' PR",
    polarity: "bear",
    patterns: [/\b(?:class action|lawsuit|shareholder alert|investor alert|investigat\w*|securities fraud|subpoena|sec charges|fiduciary)\b/i],
    headlineOnly: true,
  },
  {
    id: "restructuring",
    label: "Layoffs / restructuring",
    polarity: "bear",
    patterns: [/\b(?:layoffs?|lays off|workforce reduction|reduction in (?:force|workforce)|restructur\w*|cost[- ]cutting)\b/i],
    headlineOnly: true,
  },
  {
    id: "exec_departure",
    label: "Executive departure",
    polarity: "bear",
    patterns: [/\b(?:resigns?|resignation|steps? down|departs?|departure|terminated|ousted)\b/i],
    headlineOnly: true,
  },
  {
    id: "analyst_bear",
    label: "Analyst downgrade / PT cut",
    polarity: "bear",
    patterns: [/\bdowngrade[sd]?\b/i, /\b(?:cuts?|lowers?|lowered|slashes?|reduces?) (?:\S+ )?price target\b/i, /\b(?:sell|underperform|underweight) rating\b/i],
    headlineOnly: true,
  },
  {
    id: "insider_sell",
    label: "Insider selling",
    polarity: "bear",
    patterns: [/\b(?:ceo|cfo|director|chair\w*|insider|officer|president|founder|executive|evp|svp|coo|cmo)\b.{0,40}\b(?:sells?|sold|disposes?)\b/i],
    headlineOnly: true,
  },
  {
    id: "recall_warning",
    label: "Recall / FDA warning letter",
    polarity: "bear",
    patterns: [/\brecalls?\b/i, /\bwarning letter\b/i, /\bform 483\b/i, /\bimport alert\b/i],
    headlineOnly: true,
  },
];

export const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c] as const));

/** Order used to pick the single "primary" catalyst label for a boom (strongest first). */
export const PRIMARY_ORDER = [
  "buyout_target",
  "fda_approval",
  "topline_positive",
  "device_clearance",
  "ex_us_approval",
  "licensing_bigpharma",
  "contract_gov",
  "crypto_pivot",
  "data_positive_other",
  "filing_milestone",
  "fda_feedback",
  "fda_designation",
  "grant_funding",
  "licensing_other",
  "merger_other",
  "strategic_review",
  "earnings_beat",
  "ind_clearance",
  "stake_investment",
  "data_readout",
  "data_presentation",
  "trial_progress",
  "reimbursement",
  "product_launch",
  "debt_financing",
  "patent",
  "ai_theme",
  "acquirer",
  "analyst_bull",
  "short_squeeze",
  "insider_buy",
  "buyback",
  "compliance_regained",
  "reverse_split",
  "earnings_report",
  "analyst_reiterate",
  "investor_conference",
  "offering",
  "shelf",
  "clinical_setback",
  "delisting",
  "bankruptcy",
  "earnings_miss",
  "legal_lawfirm",
  "restructuring",
  "exec_departure",
  "analyst_bear",
  "insider_sell",
  "recall_warning",
];

/** Reaction/roundup pieces: written because the stock moved, so they can't be the catalyst. */
export const REACTION =
  /\b(?:top (?:premarket |midday |after-hours )?(?:gainers|losers|movers)|stocks? moving|movers? (?:and|&) shakers|biggest (?:gainers|losers|movers)|mid-?day movers|premarket movers|why (?:is )?.{0,40}(?:stock|shares)|(?:stock|shares) (?:is |are )?(?:soar|surg|jump|spik|skyrocket|ralli|rall|climb|plung|tumbl|sink|sank|trading (?:higher|lower)|moving|rocket|explod|halted)\w*|here'?s why|what'?s going on with)/i;

const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " ", "&#8217;": "'", "&#8220;": '"', "&#8221;": '"', "&#8211;": "-", "&#8212;": "-" };

/** HTML → plain text, with the safe-harbor / "About <Company>" boilerplate cut off. */
export function cleanArticle(html: string | null | undefined): string {
  if (!html) return "";
  let t = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h\d|br|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[#a-z0-9]+;/gi, (m) => ENTITY[m.toLowerCase()] ?? " ")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim();
  const cut = t.search(/[Ff]orward[- ][Ll]ooking [Ss]tatements|[Ss]afe [Hh]arbor|\n\s*About [A-Z][A-Za-z]|\bAbout [A-Z][A-Za-z0-9.&\- ]{1,40}\n|\bInvestor (?:Relations )?Contact:|\bMedia Contact:/);
  if (cut > 150) t = t.slice(0, cut);
  return t.trim();
}

export interface ArticleTags {
  headline: string[]; // category ids matched in the headline
  body: string[]; // matched only in the lede (non-headlineOnly categories)
}

const LEDE_CHARS = 1200;

export function classifyArticle(headline: string, lede: string): ArticleTags {
  const headTags: string[] = [];
  const bodyTags: string[] = [];
  const body = lede.slice(0, LEDE_CHARS);
  for (const c of CATEGORIES) {
    const hit = (text: string) => c.patterns.some((re) => re.test(text)) && !(c.unless ?? []).some((re) => re.test(text));
    if (hit(headline)) headTags.push(c.id);
    else if (!c.headlineOnly && body && hit(body)) bodyTags.push(c.id);
  }
  // "X to acquire Y": the subject is the buyer, so a buyout tag needs the target phrasing.
  return { headline: headTags, body: bodyTags };
}

/** Big-pharma licensing also matches the generic licensing rule; keep only the specific one. */
export function normalizeTags(tags: Set<string>): Set<string> {
  if (tags.has("licensing_bigpharma")) tags.delete("licensing_other");
  if (tags.has("buyout_target")) tags.delete("acquirer");
  if (tags.has("fda_approval")) tags.delete("filing_milestone");
  if (tags.has("topline_positive")) tags.delete("data_positive_other");
  if (tags.has("investor_conference")) tags.delete("data_presentation");
  if (tags.has("topline_positive") || tags.has("data_positive_other") || tags.has("data_presentation")) tags.delete("data_readout");
  if (tags.has("stake_investment")) tags.delete("buyout_target");
  if (tags.has("offering_pipe") || tags.has("offering_public")) tags.add("offering");
  return tags;
}

export function primaryCategory(tags: Iterable<string>): string | null {
  const set = new Set(tags);
  for (const id of PRIMARY_ORDER) if (set.has(id)) return id;
  return null;
}
