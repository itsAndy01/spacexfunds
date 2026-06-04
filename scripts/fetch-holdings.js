// scripts/fetch-holdings.js
//
// Run this manually with: node scripts/fetch-holdings.js
//
// This does the same job as the Netlify function but runs on YOUR computer.
// Useful for testing before deploying, or updating data manually.
// It reads funds.json, checks each fund's public data source,
// and writes back any SpaceX holdings it finds.

import fetch from "node-fetch";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUNDS_FILE = path.join(__dirname, "../data/funds.json");
const SPACEX_TICKER = "SPACE"; // SpaceX's IPO ticker

async function main() {
  console.log("Loading funds.json...");
  const raw = await fs.readFile(FUNDS_FILE, "utf8");
  const db = JSON.parse(raw);

  let updatedCount = 0;

  for (const fund of db.funds) {
    // Skip funds that already hold SpaceX pre-IPO (we know these)
    if (fund.status === "holds" && fund.inclusion_date === "pre-IPO") {
      console.log(`⏭  ${fund.ticker} — skipping (known pre-IPO holder)`);
      continue;
    }

    // Skip bond funds — they'll never hold SpaceX equity
    if (fund.status === "unlikely") {
      console.log(`⏭  ${fund.ticker} — skipping (not an equity fund)`);
      continue;
    }

    if (!fund.holdings_url) {
      console.log(`⚠️  ${fund.ticker} — no holdings URL configured`);
      continue;
    }

    console.log(`🔍 Checking ${fund.ticker} (${fund.name})...`);

    try {
      const result = await checkHoldingsPage(fund);

      if (result.found) {
        console.log(
          `✅ ${fund.ticker} — SpaceX FOUND at ${result.weight_pct}%`
        );
        fund.status = "holds";
        fund.spacex_weight_pct = result.weight_pct;
        fund.last_checked = new Date().toISOString();
        updatedCount++;
      } else {
        console.log(`❌ ${fund.ticker} — SpaceX not yet in holdings`);
        fund.last_checked = new Date().toISOString();
      }
    } catch (err) {
      console.error(`💥 ${fund.ticker} — Error: ${err.message}`);
    }

    // Be polite: wait 1 second between requests so we don't hammer servers
    await sleep(1000);
  }

  // Save updated funds.json
  db.last_updated = new Date().toISOString().split("T")[0];
  await fs.writeFile(FUNDS_FILE, JSON.stringify(db, null, 2));

  console.log(`\nDone. Updated ${updatedCount} funds.`);
  console.log(`funds.json saved.`);
}

async function checkHoldingsPage(fund) {
  const response = await fetch(fund.holdings_url, {
    headers: {
      "User-Agent": "SpaceXFunds.com holdings tracker (public data only)",
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  // For now: simple text search for the SpaceX ticker
  // After IPO this will work on the raw CSV/HTML from fund pages
  const text = await response.text();
  const found = text.includes(SPACEX_TICKER);

  // Try to extract weight percentage if found
  let weight_pct = null;
  if (found) {
    // Look for patterns like "SPACE,0.45" or "SPACE ... 0.45%"
    const match = text.match(
      new RegExp(`${SPACEX_TICKER}[^\\n]{0,50}?([\\d.]+)%?`, "i")
    );
    if (match) {
      weight_pct = parseFloat(match[1]);
    }
  }

  return { found, weight_pct };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch(console.error);
