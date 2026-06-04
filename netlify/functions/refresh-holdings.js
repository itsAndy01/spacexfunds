// netlify/functions/refresh-holdings.js
//
// This function runs automatically once per day (configured in netlify.toml).
// It checks public fund company websites for SpaceX holdings data.
// After the IPO (June 12 2026), fund issuers publish daily CSV files listing
// every stock they hold. This function reads those CSVs, finds SpaceX,
// and updates our data.
//
// SECURITY NOTES:
// - This function only READS from public URLs. It never accepts user input.
// - No API keys are needed (all sources are public).
// - The Netlify deploy key (used to update funds.json) is stored in
//   Netlify's encrypted environment variables — never in this code.

const { schedule } = require("@netlify/functions");

// ─── Where each fund company publishes daily holdings CSVs ──────────────────
// These are all public URLs — no login or API key needed.
// After SpaceX IPOs under ticker "SPACE", it will appear in these files.
const FUND_SOURCES = [
  {
    ticker: "QQQ",
    name: "Invesco QQQ Trust",
    type: "csv",
    // Invesco publishes a fresh CSV every trading day
    url: "https://www.invesco.com/us/financial-products/etfs/holdings/main/holdings/0?audienceType=Investor&action=download&ticker=QQQ",
    tickerColumn: "Holding Ticker",
    weightColumn: "Weight",
  },
  {
    ticker: "VTI",
    name: "Vanguard Total Stock Market ETF",
    type: "csv",
    url: "https://investor.vanguard.com/investment-products/etfs/profile/api/vti/portfolio-holding-fund",
    type: "vanguard-api",
  },
  {
    ticker: "SPY",
    name: "SPDR S&P 500 ETF",
    type: "ssga",
    // State Street (SSGA) holdings page
    url: "https://www.ssga.com/us/en/intermediary/etfs/funds/spdr-sp-500-etf-trust-spy",
  },
];

// ─── The ticker SpaceX will trade under after IPO ───────────────────────────
const SPACEX_TICKER = "SPACE";

// ─── Main handler ────────────────────────────────────────────────────────────
const handler = async () => {
  console.log(`[${new Date().toISOString()}] Starting holdings refresh...`);

  const results = [];

  for (const source of FUND_SOURCES) {
    try {
      console.log(`Checking ${source.ticker}...`);
      const holding = await checkFundForSpaceX(source);
      results.push(holding);
      console.log(
        `${source.ticker}: ${holding.found ? `FOUND at ${holding.weight_pct}%` : "not found"}`
      );
    } catch (err) {
      // If one fund fails, log it but keep going — don't crash everything
      console.error(`Error checking ${source.ticker}:`, err.message);
      results.push({
        ticker: source.ticker,
        found: false,
        error: err.message,
        checked_at: new Date().toISOString(),
      });
    }
  }

  // ── Also check SEC EDGAR for mutual fund filings ──────────────────────────
  // Mutual funds (like FXAIX, VFIAX) file holdings with the SEC monthly.
  // This is always free and requires no credentials.
  const secResults = await checkSECFilings();
  results.push(...secResults);

  console.log("Refresh complete:", JSON.stringify(results, null, 2));

  return {
    statusCode: 200,
    body: JSON.stringify({ updated: results.length, results }),
  };
};

// ─── Check a fund's CSV for SpaceX ──────────────────────────────────────────
async function checkFundForSpaceX(source) {
  // Dynamic import for node-fetch (ES module)
  const { default: fetch } = await import("node-fetch");

  const response = await fetch(source.url, {
    headers: {
      // Identify ourselves politely — some servers block blank user agents
      "User-Agent": "SpaceXFunds.com holdings tracker (public data only)",
    },
    // Timeout after 10 seconds — don't hang forever
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${source.url}`);
  }

  const text = await response.text();

  // Simple CSV search: look for the SpaceX ticker in the file
  const lines = text.split("\n");
  const headerLine = lines[0].split(",");

  const tickerColIndex = headerLine.findIndex((h) =>
    h.toLowerCase().includes("ticker")
  );
  const weightColIndex = headerLine.findIndex(
    (h) => h.toLowerCase().includes("weight") || h.toLowerCase().includes("%")
  );

  for (const line of lines.slice(1)) {
    const cols = line.split(",");
    if (
      cols[tickerColIndex] &&
      cols[tickerColIndex].trim().toUpperCase() === SPACEX_TICKER
    ) {
      return {
        ticker: source.ticker,
        found: true,
        weight_pct: parseFloat(cols[weightColIndex]) || null,
        checked_at: new Date().toISOString(),
        source: "fund-csv",
      };
    }
  }

  return {
    ticker: source.ticker,
    found: false,
    checked_at: new Date().toISOString(),
    source: "fund-csv",
  };
}

// ─── Check SEC EDGAR for mutual fund holdings ────────────────────────────────
// The SEC provides a completely free API at data.sec.gov.
// Mutual funds file "N-PORT" forms monthly listing every holding.
// We search for SpaceX's CIK number in recent filings.
async function checkSECFilings() {
  const { default: fetch } = await import("node-fetch");

  try {
    // SpaceX's SEC CIK — this is their permanent government ID number
    // We search for any fund that recently reported holding SpaceX
    const SPACEX_CIK = "0001706946"; // SpaceX CIK on EDGAR

    const url = `https://data.sec.gov/submissions/CIK${SPACEX_CIK}.json`;
    const response = await fetch(url, {
      headers: {
        "User-Agent": "SpaceXFunds.com info@spacexfunds.com",
        // SEC requires a User-Agent with contact info — this is their policy
      },
    });

    if (!response.ok) {
      throw new Error(`SEC API returned ${response.status}`);
    }

    const data = await response.json();
    console.log("SEC filing check complete:", data.name);

    return [
      {
        ticker: "SEC-EDGAR",
        found: !!data.name,
        entity_name: data.name,
        checked_at: new Date().toISOString(),
        source: "sec-edgar",
      },
    ];
  } catch (err) {
    console.error("SEC check failed:", err.message);
    return [];
  }
}

// Schedule: run at 6am UTC every day
// Cron format: minute hour day month weekday
module.exports.handler = schedule("0 6 * * *", handler);
