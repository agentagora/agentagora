import type { APIRoute } from "astro";

// Generated rather than static so the Sitemap line only appears when a
// canonical origin is configured (SITE_URL). There is no default origin.
export const GET: APIRoute = ({ site }) => {
  const lines = ["User-agent: *", "Allow: /"];
  if (site) lines.push("", `Sitemap: ${new URL("sitemap-index.xml", site).toString()}`);
  return new Response(`${lines.join("\n")}\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
