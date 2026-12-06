const API_BASE = "https://api.api-ninjas.com/v1";
const ALLOWED_ORIGIN = "*";
const SEASON = "2026";

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": ALLOWED_ORIGIN,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "Content-Type",
      "cache-control": "public, max-age=300",
      ...extra
    }
  });
}

async function api(path, params, env, cacheKey) {
  const cache = caches.default;
  const key = new Request("https://goalninety-cache.invalid/" + cacheKey);
  const cached = await cache.match(key);
  if (cached) return cached;

  const url = new URL(API_BASE + path);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, String(v)));
  const upstream = await fetch(url, {
    headers: { "X-Api-Key": env.API_NINJAS_KEY }
  });

  if (!upstream.ok) {
    const detail = await upstream.text();
    return json({ error: "El proveedor de datos ha respondido con un error.", provider_status: upstream.status, detail: detail.slice(0, 300) }, upstream.status);
  }

  const body = await upstream.json();
  const response = json(body);
  const cacheCopy = response.clone();
  await cache.put(key, cacheCopy);
  return response;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": ALLOWED_ORIGIN,
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "Content-Type",
          "access-control-max-age": "86400"
        }
      });
    }
    if (request.method !== "GET") return json({ error: "Método no permitido" }, 405);

    const url = new URL(request.url);
    if (url.pathname === "/api/health") return json({ ok: true, competition: "LaLiga EA SPORTS", season: SEASON });
    if (url.pathname === "/api/news") {
      const cache = caches.default;
      const cacheKey = new Request("https://goalninety-cache.invalid/news-laliga-es");
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const feeds = [
        "https://feeds.as.com/mrss-s/pages/as/site/as.com/section/futbol/portada/",
        "https://e00-marca.uecdn.es/rss/futbol/primera-division.xml",
        "https://feeds.footballco.com/goal/feed/q2kz6pljdf9xr2hi",
        "https://www.marca.com/rss/googlenews/portada.xml"
      ];
      const decode = value => value
        .replace(/<!\[CDATA\[|\]\]>/g, "")
        .replace(/&amp;/g, "&").replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
      for (const feedUrl of feeds) {
        try {
          const upstream = await fetch(feedUrl, {
            headers: {
              "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.1)",
              "accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
            }
          });
          if (!upstream.ok) continue;
          const xml = await upstream.text();
          if (!/<item[\s>]/i.test(xml)) continue;
          const items = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)]
            .slice(0, 15)
            .map(match => {
              const field = name => {
                const pattern = new RegExp("<(?:[\\w.-]+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?" + name + ">", "i");
                const found = match[1].match(pattern);
                return found ? decode(found[1]) : "";
              };
              let articleUrl = field("link");
              try {
                const parsed = new URL(articleUrl);
                const realUrl = parsed.searchParams.get("url");
                if (realUrl) articleUrl = realUrl;
              } catch {}
              return {
                title: field("title"),
                url: articleUrl,
                published: field("pubDate"),
                source: field("source") || field("Source")
              };
            })
            .filter(item => item.title && item.url && /^https?:\/\//i.test(item.url));
          if (!items.length) continue;
          const response = json(items, 200, { "cache-control": "public, max-age=900" });
          await cache.put(cacheKey, response.clone());
          return response;
        } catch (error) {
          // Prueba la siguiente fuente RSS si una de ellas no responde.
        }
      }
      return json({ error: "Las fuentes de noticias no están disponibles temporalmente." }, 502);
    }
    if (!env.API_NINJAS_KEY) return json({ error: "Falta configurar el secreto API_NINJAS_KEY en Cloudflare." }, 503);

    if (url.pathname === "/api/standings") {
      return api("/soccerstandings", { league: "laliga", season: SEASON }, env, "standings-" + SEASON);
    }
    if (url.pathname === "/api/clubs") {
      const team = url.searchParams.get("team");
      const params = team ? { league: "laliga", team } : { league: "laliga" };
      return api("/soccerclubs", params, env, "clubs-laliga-" + (team || "all"));
    }
    if (url.pathname === "/api/matches") {
      const offset = Math.max(0, Math.min(350, Number(url.searchParams.get("offset") || 0)));
      const team = url.searchParams.get("team");
      const requestedStatus = url.searchParams.get("status");
      const allowedStatuses = ["scheduled", "in_progress", "final", "postponed", "canceled", "suspended", "delayed"];
      const status = allowedStatuses.includes(requestedStatus) ? requestedStatus : "";
      const params = { league: "laliga", season: SEASON, offset };
      if (team) params.team = team;
      if (status) params.status = status;
      const cacheKey = "matches-" + SEASON + "-" + (team || "all") + "-" + (status || "all") + "-" + offset;
      return api("/soccermatches", params, env, cacheKey);
    }
    return json({ error: "Ruta no encontrada" }, 404);
  }
};