#!/usr/bin/env node

const https = require("https");
const url = require("url");

const API_KEY = process.env.POSTHOG_API_KEY;
const PROJECT_ID = process.env.POSTHOG_PROJECT_ID;
const HOST = process.env.POSTHOG_HOST || "https://us.posthog.com";

if (!API_KEY || !PROJECT_ID) {
  console.error(
    "Missing env vars. Set POSTHOG_API_KEY and POSTHOG_PROJECT_ID.\n" +
      "Get your API key: PostHog → Settings → Personal API Keys"
  );
  process.exit(1);
}

// Parse args
const args = process.argv.slice(2);
let query = null;
let outputFormat = "table"; // table, json, csv
let limitOverride = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") outputFormat = "json";
  else if (args[i] === "--csv") outputFormat = "csv";
  else if (args[i] === "--limit" && args[i + 1]) limitOverride = parseInt(args[++i]);
  else if (!query) query = args[i];
}

if (!query) {
  console.error("Usage: query.js <hogql-query> [--json] [--csv] [--limit N]");
  console.error('Example: query.js "SELECT event, count() FROM events GROUP BY event LIMIT 10"');
  process.exit(1);
}

// Apply limit override
if (limitOverride && !query.toLowerCase().includes("limit")) {
  query = query.replace(/;?\s*$/, ` LIMIT ${limitOverride}`);
}

async function runQuery(hogql) {
  const endpoint = `${HOST}/api/projects/${PROJECT_ID}/query/`;

  const body = JSON.stringify({
    query: {
      kind: "HogQLQuery",
      query: hogql,
    },
  });

  const parsed = new url.URL(endpoint);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${API_KEY}`,
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            try {
              const err = JSON.parse(data);
              reject(new Error(`HTTP ${res.statusCode}: ${err.detail || err.error || data}`));
            } catch {
              reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 500)}`));
            }
            return;
          }
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error(`Failed to parse response: ${e.message}`));
          }
        });
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function formatTable(columns, results) {
  if (!results || results.length === 0) {
    console.log("(no results)");
    return;
  }

  const headers = columns || results[0].map((_, i) => `col_${i}`);

  // Stringify all values
  const rows = results.map((row) =>
    row.map((v) => {
      if (v === null || v === undefined) return "null";
      if (typeof v === "object") return JSON.stringify(v);
      return String(v);
    })
  );

  // Calculate column widths
  const widths = headers.map((h, i) =>
    Math.min(
      60,
      Math.max(h.length, ...rows.map((r) => (r[i] || "").length))
    )
  );

  // Truncate cells to max width
  const truncate = (s, w) => (s.length > w ? s.slice(0, w - 1) + "…" : s);

  // Print header
  const headerLine = headers.map((h, i) => truncate(h, widths[i]).padEnd(widths[i])).join(" │ ");
  const separator = widths.map((w) => "─".repeat(w)).join("─┼─");

  console.log(headerLine);
  console.log(separator);

  // Print rows
  for (const row of rows) {
    const line = row.map((v, i) => truncate(v, widths[i]).padEnd(widths[i])).join(" │ ");
    console.log(line);
  }

  console.log(`\n${results.length} row(s)`);
}

function formatCsv(columns, results) {
  const headers = columns || results[0].map((_, i) => `col_${i}`);
  const escape = (v) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };
  console.log(headers.map(escape).join(","));
  for (const row of results) {
    console.log(row.map(escape).join(","));
  }
}

(async () => {
  try {
    const result = await runQuery(query);

    if (outputFormat === "json") {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const columns = result.columns || [];
    const results = result.results || [];

    if (outputFormat === "csv") {
      formatCsv(columns, results);
    } else {
      formatTable(columns, results);
    }

    // Show query timing if available
    if (result.timings) {
      const total = result.timings.reduce((sum, t) => sum + (t.t || 0), 0);
      if (total > 0) console.log(`Query time: ${total.toFixed(2)}s`);
    }
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
})();
