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
    if (url.pathname === "/api/live") {
      const competitions = {
        laliga: { code: "esp.1", name: "LaLiga" },
        premier: { code: "eng.1", name: "Premier League" },
        bundesliga: { code: "ger.1", name: "Bundesliga" },
        seriea: { code: "ita.1", name: "Serie A" },
        ligue1: { code: "fra.1", name: "Ligue 1" },
        champions: { code: "uefa.champions", name: "Champions League" }
      };
      const selected = competitions[url.searchParams.get("competition") || "laliga"] || competitions.laliga;
      const cache = caches.default;
      const cacheKey = new Request("https://goalninety-cache.invalid/espn-live-" + selected.code);
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      try {
        const upstream = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/" + selected.code + "/scoreboard", {
          headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)", "accept": "application/json" },
          cf: { cacheTtl: 20, cacheEverything: true }
        });
        if (!upstream.ok) return json({ error: "ESPN no está disponible temporalmente.", provider_status: upstream.status }, 502);
        const body = await upstream.json();
        const events = (body.events || []).map(event => {
          const competition = (event.competitions || [])[0] || {};
          const status = competition.status || event.status || {};
          const competitors = competition.competitors || [];
          const home = competitors.find(team => team.homeAway === "home") || competitors[0] || {};
          const away = competitors.find(team => team.homeAway === "away") || competitors[1] || {};
          return {
            id: event.id || competition.id || "",
            competition: selected.name,
            status: status.type && status.type.state === "in" ? "in_progress" : (status.type && status.type.state) || "scheduled",
            clock: status.displayClock || status.type && (status.type.shortDetail || status.type.detail) || "",
            home_score: home.score == null ? null : Number(home.score),
            away_score: away.score == null ? null : Number(away.score),
            home_team: { name: home.team && (home.team.displayName || home.team.name) || "Local" },
            away_team: { name: away.team && (away.team.displayName || away.team.name) || "Visitante" },
            date: event.date || competition.date || "",
            venue: competition.venue && { name: competition.venue.fullName || "" }
          };
        }).filter(match => match.status === "in_progress");
        const response = json(events, 200, { "cache-control": "public, max-age=20" });
        await cache.put(cacheKey, response.clone());
        return response;
      } catch (error) {
        return json({ error: "No se pudieron consultar los marcadores en directo.", detail: String(error && error.message || error).slice(0, 180) }, 502);
      }
    }

    if (url.pathname === "/api/broadcast") {
      const competition = (url.searchParams.get("competition") || "laliga").toLowerCase();
      const slug = competition.includes("premier") ? "premier" : competition.includes("bundes") ? "bundesliga" : competition.includes("serie") ? "seriea" : competition.includes("ligue") ? "ligue1" : competition.includes("champions") ? "champions" : "laliga";
      const home = (url.searchParams.get("home") || "").trim();
      const away = (url.searchParams.get("away") || "").trim();
      const matchDate = (url.searchParams.get("date") || "").slice(0, 10);
      const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const homeKey = normalize(home), awayKey = normalize(away);
      const result = { available: false, confirmed: false, channel: "", platform: "", note: "No hay una emisión concreta confirmada para este encuentro.", source: "", source_url: "" };

      if (slug === "laliga") {
        const monthNumbers = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
        const seasonDateYear = month => month >= 8 ? 2026 : 2027;
        const toDayNumber = (day, month) => {
          const m = monthNumbers[normalize(month)];
          if (!m) return null;
          return Math.floor(Date.UTC(seasonDateYear(m), m - 1, Number(day)) / 86400000);
        };
        const stripHtml = html => html
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;|&#160;/gi, " ")
          .replace(/&amp;/gi, "&")
          .replace(/&quot;/gi, '"')
          .replace(/&#39;|&apos;/gi, "'")
          .replace(/&lt;/gi, "<")
          .replace(/&gt;/gi, ">")
          .replace(/\s+/g, " ")
          .trim();
        const aliases = value => {
          const key = normalize(value);
          const list = [key];
          if (key.includes("real betis")) list.push("betis");
          if (key.includes("athletic club")) list.push("athletic");
          if (key.includes("atletico madrid")) list.push("atletico");
          if (key.includes("racing")) list.push("r racing club", "racing club", "racing santander");
          if (key.includes("real sociedad")) list.push("real sociedad");
          if (key.includes("celta")) list.push("celta");
          if (key.includes("espanyol")) list.push("espanol", "espanyol");
          if (key.includes("osasuna")) list.push("osasuna");
          if (key.includes("alaves")) list.push("alaves");
          if (key.includes("deportivo")) list.push(key.includes("alaves") ? "deportivo alaves" : "rc deportivo");
          if (key.includes("barcelona")) list.push("barcelona");
          if (key.includes("real madrid")) list.push("real madrid");
          return [...new Set(list.filter(Boolean))];
        };
        const homeAliases = aliases(home), awayAliases = aliases(away);
        const containsTeam = (text, teamAliases) => teamAliases.some(alias => text.includes(normalize(alias)));
        const classify = snippet => {
          const channels = [];
          const platforms = [];
          if (/dazn\s*en\s*abierto/i.test(snippet)) {
            channels.push("DAZN EN ABIERTO");
            platforms.push("DAZN");
          }
          if (/dazn\s*laliga/i.test(snippet)) {
            channels.push("DAZN LaLiga");
            platforms.push("DAZN");
          }
          if (/movistar\s*laliga/i.test(snippet)) {
            channels.push("Movistar LALIGA");
            platforms.push("Movistar Plus+");
          }
          if (/orange\s*futbol\s*1/i.test(snippet)) {
            channels.push("Orange Fútbol 1");
            platforms.push("Orange TV");
          }
          if (/movistar\s*plus\+/i.test(snippet) && !channels.includes("Movistar LALIGA")) {
            channels.push("Movistar Plus+");
            platforms.push("Movistar Plus+");
          }
          if (/\bdazn\b/i.test(snippet) && !channels.some(item => item.startsWith("DAZN"))) {
            channels.push("DAZN");
            platforms.push("DAZN");
          }
          return { channel: [...new Set(channels)].join(" · "), platform: [...new Set(platforms)].join(" / ") };
        };

        const sources = [];
        // La guía de jornadas permite localizar la emisión por fecha y equipos,
        // sin mantener excepciones manuales para partidos concretos.
        if (/^\d{4}-\d{2}-\d{2}$/.test(matchDate)) {
          try {
            const indexUrl = "https://www.laligaprogramacion.com/calendario/2026-2027";
            const indexResponse = await fetch(indexUrl, {
              headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINITY/1.0)", "accept": "text/html" },
              cf: { cacheTtl: 900, cacheEverything: true }
            });
            if (indexResponse.ok) {
              const indexHtml = await indexResponse.text();
              const targetDay = Math.floor(Date.UTC(Number(matchDate.slice(0, 4)), Number(matchDate.slice(5, 7)) - 1, Number(matchDate.slice(8, 10))) / 86400000);
              const links = [...indexHtml.matchAll(/<a\b[^>]*href=["']([^"']*\/calendario\/2026-2027\/jornada-(\d+))["'][^>]*>([\s\S]*?)<\/a>/gi)];
              let selectedRound = "";
              for (const link of links) {
                const label = normalize(stripHtml(link[3]));
                const dates = [...label.matchAll(/(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)/g)];
                if (!dates.length) continue;
                const startDate = toDayNumber(dates[0][1], dates[0][2]);
                const endMatch = dates.length > 1 ? dates[1] : dates[0];
                const endDate = toDayNumber(endMatch[1], endMatch[2]);
                if (startDate !== null && endDate !== null && targetDay >= startDate && targetDay <= endDate) {
                  selectedRound = link[2];
                  break;
                }
              }
              if (selectedRound) {
                sources.push({
                  url: "https://www.laligaprogramacion.com/calendario/2026-2027/jornada-" + selectedRound,
                  name: "LaLiga Programación"
                });
              }
            }
          } catch (_) {}
        }
        sources.push(
          { url: "https://www.laliga.com/iframes/external-consumer-broadcast", name: "LaLiga" },
          { url: "https://www.laligaprogramacion.com/dazn/laliga", name: "LaLiga Programación" },
          { url: "https://www.laligaprogramacion.com/movistar/laliga", name: "LaLiga Programación" },
          { url: "https://www.movistar.es/tv/agenda-deportiva/calendario-laliga-futbol-televisados", name: "Guía de Movistar" }
        );

        const foundChannels = [];
        const foundPlatforms = [];
        const foundSources = [];
        for (const source of sources) {
          try {
            const upstream = await fetch(source.url, {
              headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINITY/1.0)", "accept": "text/html" },
              cf: { cacheTtl: 300, cacheEverything: true }
            });
            if (!upstream.ok) continue;
            const html = await upstream.text();
            let blocks = [];
            const tableRows = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)];
            const articleCards = [...html.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/gi)];
            const listCards = [...html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)];
            const headings = [...html.matchAll(/<h3\b[^>]*>[\s\S]*?<\/h3>/gi)];
            if (tableRows.length) {
              blocks = tableRows.map(item => item[0]);
            } else if (headings.length) {
              blocks = headings.map((item, index) => {
                const next = headings[index + 1];
                const blockEnd = next ? next.index : Math.min(html.length, item.index + 2400);
                return html.slice(item.index, blockEnd);
              });
            } else if (articleCards.length) {
              blocks = articleCards.map(item => item[0]);
            } else if (listCards.length) {
              blocks = listCards.map(item => item[0]);
            } else {
              const wholeText = normalize(stripHtml(html));
              const hp = homeAliases.map(alias => wholeText.indexOf(normalize(alias))).filter(index => index >= 0);
              const ap = awayAliases.map(alias => wholeText.indexOf(normalize(alias))).filter(index => index >= 0);
              let closest = Infinity;
              for (const h of hp) for (const a of ap) closest = Math.min(closest, Math.abs(h - a));
              if (closest <= 120) blocks = [html];
            }

            for (const block of blocks) {
              const blockText = normalize(stripHtml(block));
              if (!containsTeam(blockText, homeAliases) || !containsTeam(blockText, awayAliases)) continue;
              const detected = classify(blockText);
              if (!detected.channel) continue;
              for (const channel of detected.channel.split(" · ")) {
                if (channel && !foundChannels.includes(channel)) foundChannels.push(channel);
              }
              for (const platform of detected.platform.split(" / ")) {
                if (platform && !foundPlatforms.includes(platform)) foundPlatforms.push(platform);
              }
              if (!foundSources.some(item => item.name === source.name)) foundSources.push(source);
            }
          } catch (_) {}
        }
        // Si una fuente solo dice DAZN y otra identifica el canal concreto,
        // mostramos el canal concreto en lugar de duplicar la plataforma.
        if (foundChannels.some(channel => channel.startsWith("DAZN EN ABIERTO") || channel === "DAZN LaLiga")) {
          const genericIndex = foundChannels.indexOf("DAZN");
          if (genericIndex >= 0) foundChannels.splice(genericIndex, 1);
        }
        if (foundChannels.length) {
          result.available = true;
          result.confirmed = true;
          result.channel = foundChannels.join(" · ");
          result.platform = foundPlatforms.join(" / ");
          result.note = foundChannels.includes("DAZN EN ABIERTO")
            ? "La guía identifica una emisión en abierto para este encuentro. Comprueba las condiciones de acceso de tu operador."
            : "Emisión asignada a este encuentro según las guías de programación. El acceso depende del servicio y del paquete contratado.";
          if (foundChannels.includes("Movistar LALIGA")) result.note += " En Movistar Plus+ corresponde al dial 54/57.";
          if (foundChannels.includes("DAZN LaLiga")) result.note += " En Movistar Plus+ corresponde a los diales 55/58.";
          result.source = [...new Set(foundSources.map(item => item.name))].join(" + ");
          result.source_url = foundSources[0] && foundSources[0].url || "";
        }
      } else {
        const rights = {
          champions: { platform: "Movistar Plus+ y Orange TV", channel: "Liga de Campeones por M+", source: "Guía de derechos 2026/27", source_url: "https://www.simuladorfutbol.com/donde-ver/" },
          premier: { platform: "DAZN", channel: "DAZN", source: "DAZN", source_url: "https://dazngroup.com/press-room/arranca-la-temporada-2026-27-de-laliga-ea-sports-en-dazn/" },
          bundesliga: { platform: "DAZN", channel: "DAZN", source: "DAZN", source_url: "https://dazngroup.com/press-room/arranca-la-temporada-2026-27-de-laliga-ea-sports-en-dazn/" },
          seriea: { platform: "DAZN", channel: "DAZN", source: "DAZN", source_url: "https://dazngroup.com/press-room/arranca-la-temporada-2026-27-de-laliga-ea-sports-en-dazn/" },
          ligue1: { platform: "DAZN", channel: "DAZN", source: "DAZN", source_url: "https://dazngroup.com/press-room/arranca-la-temporada-2026-27-de-laliga-ea-sports-en-dazn/" }
        };
        const right = rights[slug];
        if (right) {
          result.available = true;
          result.platform = right.platform;
          result.channel = right.channel;
          result.source = right.source;
          result.source_url = right.source_url;
          result.note = "La plataforma dispone de derechos de esta competición en España, pero el canal y la emisión de este partido no están confirmados individualmente.";
        }
      }
      return json(result, 200, { "cache-control": "public, max-age=300" });
    }
    if (url.pathname === "/api/news") {
      const cache = caches.default;
      const cacheKey = new Request("https://goalninety-cache.invalid/news-laliga-es");
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const feeds = [
        { url: "https://feeds.as.com/mrss-s/pages/as/site/as.com/section/futbol/portada/", name: "AS" },
        { url: "https://e00-marca.uecdn.es/rss/futbol/primera-division.xml", name: "MARCA LaLiga" },
        { url: "https://feeds.footballco.com/goal/feed/q2kz6pljdf9xr2hi", name: "GOAL" },
        { url: "https://e00-marca.uecdn.es/rss/portada.xml", name: "MARCA" }
      ];
      const decode = value => value
        .replace(/<!\[CDATA\[|\]\]>/g, "")
        .replace(/&amp;/g, "&").replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
      const diagnostics = [];
      for (const feed of feeds) {
        try {
          const upstream = await fetch(feed.url, {
            headers: {
              "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.2; +https://github.com/davidijoficial-byte/goalninety)",
              "accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"
            },
            cf: { cacheTtl: 300, cacheEverything: true }
          });
          if (!upstream.ok) {
            diagnostics.push(feed.name + ": HTTP " + upstream.status);
            continue;
          }
          const xml = await upstream.text();
          const blocks = [...xml.matchAll(/<(?:[\w.-]+:)?(?:item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?(?:item|entry)>/gi)];
          if (!blocks.length) {
            diagnostics.push(feed.name + ": formato RSS/Atom no reconocido");
            continue;
          }
          const items = blocks.slice(0, 20).map(match => {
            const field = name => {
              const pattern = new RegExp("<(?:[\\w.-]+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?" + name + ">", "i");
              const found = match[1].match(pattern);
              return found ? decode(found[1].replace(/<[^>]+>/g, " ")) : "";
            };
            let articleUrl = field("link");
            if (!articleUrl) {
              const linkTag = match[1].match(/<(?:[\w.-]+:)?link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i);
              if (linkTag) articleUrl = decode(linkTag[1]);
            }
            const published = field("pubDate") || field("published") || field("updated") || field("dc:date");
            return {
              title: field("title"),
              url: articleUrl,
              published,
              source: field("source") || feed.name
            };
          }).filter(item => item.title && item.url && /^https?:\/\//i.test(item.url));
          if (!items.length) {
            diagnostics.push(feed.name + ": no se encontraron titulares válidos");
            continue;
          }
          const response = json(items, 200, { "cache-control": "public, max-age=900" });
          await cache.put(cacheKey, response.clone());
          return response;
        } catch (error) {
          diagnostics.push(feed.name + ": " + String(error && error.message || error).slice(0, 120));
        }
      }
      return json({ error: "No se pudo leer ninguna fuente de noticias.", diagnostics }, 502);
    }
    if (url.pathname === "/api/team-logo") {
      const name = (url.searchParams.get("name") || "").trim();
      if (!name) return new Response(null, { status: 404 });
      const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const cache = caches.default;
      const cacheKey = new Request("https://goalninety-cache.invalid/team-logo-v1-" + encodeURIComponent(normalize(name)));
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      let logo = "";
      try {
        const upstream = await fetch("https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=" + encodeURIComponent(name), {
          headers: { "accept": "application/json", "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)" }
        });
        if (upstream.ok) {
          const body = await upstream.json();
          const teams = Array.isArray(body.teams) ? body.teams : [];
          const wanted = normalize(name);
          const match = teams.find(team => normalize(team.strTeam) === wanted) ||
            teams.find(team => normalize(team.strTeamAlternate).split(/[;,]/).map(normalize).includes(wanted));
          logo = match && (match.strBadge || match.strTeamBadge || match.strTeamLogo) || "";
        }
      } catch (_) {}
      let host = "";
      try { host = new URL(logo).hostname; } catch (_) {}
      if (!logo || !(host === "thesportsdb.com" || host.endsWith(".thesportsdb.com"))) {
        const missing = new Response(null, { status: 404, headers: { "cache-control": "public, max-age=21600" } });
        await cache.put(cacheKey, missing.clone());
        return missing;
      }
      const response = new Response(null, { status: 302, headers: { "location": logo, "cache-control": "public, max-age=604800" } });
      await cache.put(cacheKey, response.clone());
      return response;
    }
    if (url.pathname === "/api/player-photo") {
      const name = (url.searchParams.get("name") || "").trim();
      const team = (url.searchParams.get("team") || "").trim();
      if (!name) return json({ error: "Indica el nombre del jugador." }, 400);
      const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const cache = caches.default;
      const cacheKey = new Request("https://goalninety-cache.invalid/player-photo-v2-" + encodeURIComponent(normalize(name)) + "-" + encodeURIComponent(normalize(team)));
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      let photo = "";
      try {
        const endpoint = "https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=" + encodeURIComponent(name);
        const upstream = await fetch(endpoint, { headers: { "accept": "application/json", "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)" } });
        if (upstream.ok) {
          const body = await upstream.json();
          const players = Array.isArray(body.player) ? body.player : [];
          const wantedName = normalize(name);
          const wantedTeam = normalize(team);
          const exact = players.filter(player => normalize(player.strPlayer) === wantedName);
          const teamMatch = exact.find(player => normalize(player.strTeam) === wantedTeam) ||
            exact.find(player => wantedTeam && (normalize(player.strTeam).includes(wantedTeam) || wantedTeam.includes(normalize(player.strTeam))));
          const matching = exact.length === 1 ? exact[0] : teamMatch;
          photo = matching && (matching.strCutout || matching.strThumb || matching.strRender) || "";
        }
      } catch (_) {}
      if (!photo) {
        try {
          const wikiUrl = "https://en.wikipedia.org/w/api.php?action=query&titles=" + encodeURIComponent(name) +
            "&redirects=1&prop=pageimages%7Cextracts&exintro=1&explaintext=1&piprop=thumbnail&pithumbsize=500&format=json";
          const wiki = await fetch(wikiUrl, { headers: { "accept": "application/json", "user-agent": "GOALNINETY/1.0 (football player photo lookup)" } });
          if (wiki.ok) {
            const data = await wiki.json();
            const pages = Object.values(data.query && data.query.pages || {});
            const page = pages.find(item => item && item.thumbnail && normalize(item.title) === normalize(name) &&
              /footballer|football player|soccer player|professional football/i.test(item.extract || ""));
            if (page) photo = page.thumbnail.source || "";
          }
        } catch (_) {}
      }
      let host = "";
      try { host = new URL(photo).hostname; } catch (_) {}
      const allowedHost = host.endsWith("thesportsdb.com") || host === "upload.wikimedia.org" || host.endsWith(".wikimedia.org");
      if (!photo || !allowedHost) {
        const missing = new Response(null, { status: 404, headers: { "cache-control": "public, max-age=21600" } });
        await cache.put(cacheKey, missing.clone());
        return missing;
      }
      const response = new Response(null, { status: 302, headers: { "location": photo, "cache-control": "public, max-age=604800" } });
      await cache.put(cacheKey, response.clone());
      return response;
    }
    if (url.pathname === "/api/players") {
      if (!env.API_NINJAS_KEY) return json({ error: "Falta configurar el secreto API_NINJAS_KEY en Cloudflare." }, 503);
      const team = (url.searchParams.get("team") || "").trim();
      const name = (url.searchParams.get("name") || "").trim();
      const playerId = (url.searchParams.get("player_id") || "").trim();
      const position = (url.searchParams.get("position") || "").trim().toUpperCase();
      if (!team && !name && !playerId) return json({ error: "Indica team, name o player_id." }, 400);
      if (position && !["G", "D", "M", "F"].includes(position)) return json({ error: "Posición no válida. Usa G, D, M o F." }, 400);
      const params = { league: "laliga" };
      if (team) params.team = team;
      if (name) params.name = name;
      if (playerId) params.player_id = playerId;
      if (position) params.position = position;
      const key = "players-laliga-" + [team, name.toLowerCase(), playerId, position].join("-");
      return api("/soccerplayers", params, env, key);
    }
    if (url.pathname === "/api/match-videos") {
      const id = (url.searchParams.get("id") || "").trim();
      const competitions = { laliga: "esp.1", premier: "eng.1", bundesliga: "ger.1", seriea: "ita.1", ligue1: "fra.1", champions: "uefa.champions" };
      const code = competitions[url.searchParams.get("competition") || "laliga"] || competitions.laliga;
      if (!/^\d{1,20}$/.test(id)) return json({ error: "Identificador de partido no válido." }, 400);
      const cache = caches.default;
      const key = new Request("https://goalninety-cache.invalid/match-videos-" + code + "-" + id);
      const cached = await cache.match(key);
      if (cached) return cached;
      try {
        const upstream = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/" + code + "/summary?event=" + encodeURIComponent(id), { headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)", "accept": "application/json" }, cf: { cacheTtl: 300, cacheEverything: true } });
        if (!upstream.ok) return json({ error: "Los vídeos del encuentro no están disponibles.", provider_status: upstream.status }, 502);
        const body = await upstream.json();
        const raw = Array.isArray(body.videos) ? body.videos : (Array.isArray(body.content?.videos) ? body.content.videos : []);
        const videos = raw.map(item => {
          const links = item.links || {};
          const href = links.web?.href || links.source?.href || links.mobile?.href || item.url || "";
          const thumb = item.thumbnail || item.images?.[0]?.url || item.image?.url || "";
          return { id: String(item.id || ""), title: String(item.headline || item.title || item.description || "Vídeo del partido").slice(0, 180), description: String(item.description || item.caption || "").slice(0, 300), url: href, thumbnail: thumb, duration: item.duration || null, published: item.published || item.date || null };
        }).filter(item => item.url.startsWith("https://") || item.url.startsWith("http://"));
        const response = json({ available: videos.length > 0, videos }, 200, { "cache-control": "public, max-age=300" });
        await cache.put(key, response.clone());
        return response;
      } catch (error) {
        return json({ error: "No se pudieron consultar los vídeos del partido.", detail: String(error && error.message || error).slice(0, 160) }, 502);
      }
    }
    if (url.pathname === "/api/match-lineups") {
      let id = (url.searchParams.get("id") || "").trim();
      const competitions = { laliga: "esp.1", premier: "eng.1", bundesliga: "ger.1", seriea: "ita.1", ligue1: "fra.1", champions: "uefa.champions" };
      const slug = url.searchParams.get("competition") || "laliga";
      const code = competitions[slug] || competitions.laliga;
      const home = (url.searchParams.get("home") || "").trim();
      const away = (url.searchParams.get("away") || "").trim();
      const rawDate = (url.searchParams.get("date") || "").trim();
      const dateKey = rawDate.replace(/[^0-9]/g, "").slice(0, 8);
      const cache = caches.default;
      try {
        // Los IDs de API-Ninjas no son IDs ESPN. Si tenemos equipos y fecha, resolver siempre el evento ESPN, aunque el ID recibido sea numérico.
        if (home && away && /^\d{8}$/.test(dateKey)) {
          const scoreboardUrl = "https://site.api.espn.com/apis/site/v2/sports/soccer/" + code + "/scoreboard?dates=" + dateKey;
          const scoreboard = await fetch(scoreboardUrl, {
            headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINITY/1.0)", "accept": "application/json" },
            cf: { cacheTtl: 60, cacheEverything: true }
          });
          if (!scoreboard.ok) return json({ available: false, error: "No se pudo localizar el encuentro en el calendario del proveedor.", teams: [] }, 200);
          const board = await scoreboard.json();
          const norm = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const sameTeam = (x, y) => {
            const nx = norm(x), ny = norm(y);
            return !!nx && !!ny && (nx === ny || nx.includes(ny) || ny.includes(nx));
          };
          const event = (board.events || []).find(item => {
            const competition = (item.competitions || [])[0] || {};
            const competitors = competition.competitors || [];
            const h = competitors.find(team => team.homeAway === "home") || competitors[0] || {};
            const a = competitors.find(team => team.homeAway === "away") || competitors[1] || {};
            const eventDate = String(item.date || competition.date || "").replace(/[^0-9]/g, "").slice(0, 8);
            return eventDate === dateKey && sameTeam(h.team && (h.team.displayName || h.team.name), home) && sameTeam(a.team && (a.team.displayName || a.team.name), away);
          });
          if (!event || !/^\d{1,20}$/.test(String(event.id || ""))) {
            return json({ available: false, error: "Todavía no se ha localizado este partido en el calendario de alineaciones del proveedor.", teams: [] }, 200);
          }
          id = String(event.id);
        }
        const key = new Request("https://goalninety-cache.invalid/match-lineups-" + code + "-" + id);
        const cached = await cache.match(key);
        if (cached) return cached;
        const upstream = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/" + code + "/summary?event=" + encodeURIComponent(id), {
          headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINITY/1.0)", "accept": "application/json" },
          cf: { cacheTtl: 60, cacheEverything: true }
        });
        if (!upstream.ok) return json({ available: false, error: "Alineaciones no disponibles en el proveedor.", teams: [] }, 200);
        const body = await upstream.json();
        const buckets = [];
        const asEntries = value => {
          if (Array.isArray(value)) return value;
          if (value && typeof value === "object") {
            if (Array.isArray(value.items)) return value.items;
            if (Array.isArray(value.athletes)) return value.athletes;
            if (Array.isArray(value.roster)) return value.roster;
            if (Array.isArray(value.players)) return value.players;
            if (value.athlete || value.player || value.displayName || value.fullName || value.name) return [value];
          }
          return [];
        };
        const addBucket = (team, rawEntries) => {
          const entries = asEntries(rawEntries);
          const name = team && (team.displayName || team.name || team.shortDisplayName) || "";
          if (!name) return;
          let bucket = buckets.find(item => item.name && name && item.name === name);
          if (!bucket) { bucket = { name, formation: team && (team.formation || team.form || "") || "", color: String(team && (team.color || team.teamColor) || ""), alternateColor: String(team && (team.alternateColor || team.alternateTeamColor) || ""), players: [] }; buckets.push(bucket); }
          for (const entry of entries) {
            const athlete = entry.athlete || entry.player || entry;
            if (!athlete || !(athlete.displayName || athlete.fullName || athlete.name)) continue;
            const pos = athlete.position || entry.position || {};
            const player = {
              id: String(athlete.id || entry.id || ""),
              name: athlete.displayName || athlete.fullName || athlete.name,
              number: athlete.jersey || athlete.jerseyNumber || athlete.number || entry.jersey || entry.jerseyNumber || "",
              position: typeof pos === "string" ? pos : (pos.abbreviation || pos.name || athlete.positionAbbreviation || entry.positionAbbreviation || ""),
              starter: entry.starter === true || entry.starter === "true" || entry.starter === 1 || athlete.starter === true || entry.isStarter === true || entry.isStarter === 1,
              substitute: entry.substitute === true || entry.substitute === "true" || entry.substitute === 1 || athlete.substitute === true
            };
            if (!bucket.players.some(p => p.id && p.id === player.id || p.name === player.name)) bucket.players.push(player);
          }
        };
        const rosterGroups = Array.isArray(body.rosters) ? body.rosters : asEntries(body.rosters);
        for (const roster of rosterGroups) {
          const team = roster.team || roster;
          addBucket(team, roster.roster || roster.players || roster.athletes || roster.entries || []);
        }
        for (const group of (body.boxscore && body.boxscore.players || [])) {
          const entries = [];
          for (const statGroup of (group.statistics || [])) {
            for (const athlete of (statGroup.athletes || [])) entries.push(athlete);
          }
          addBucket(group.team || {}, entries);
        }
        const competitors = body.header && body.header.competitions && body.header.competitions[0] && body.header.competitions[0].competitors || [];
        for (const competitor of competitors) {
          const team = competitor.team || {};
          const bucket = buckets.find(item => item.name && item.name === (team.displayName || team.name));
          if (bucket && !bucket.formation) bucket.formation = competitor.formation || "";
          if (competitor.roster) addBucket(team, competitor.roster);
          else if (!bucket) addBucket(team, []);
        }
        const teams = buckets.slice(0, 2).map(team => ({
          name: team.name,
          color: team.color,
          alternateColor: team.alternateColor,
          formation: team.formation || "",
          players: team.players,
          starters: team.players.filter(p => p.starter),
          substitutes: team.players.filter(p => p.substitute || !p.starter)
        }));
        const available = teams.some(team => team.starters.length || team.players.length);
        const response = json({
          available,
          confirmed: teams.some(team => team.starters.length >= 11),
          teams,
          note: available ? "Alineaciones obtenidas del proveedor de datos." : "El proveedor todavía no ha publicado las alineaciones de este encuentro."
        }, 200, { "cache-control": "public, max-age=60" });
        await cache.put(key, response.clone());
        return response;
      } catch (error) {
        return json({ available: false, error: "No se pudieron consultar las alineaciones.", detail: String(error && error.message || error).slice(0, 160), teams: [] }, 502);
      }
    }
    if (url.pathname === "/api/match-stats") {
      let id = (url.searchParams.get("id") || "").trim();
      const competitions = { laliga: "esp.1", premier: "eng.1", bundesliga: "ger.1", seriea: "ita.1", ligue1: "fra.1", champions: "uefa.champions" };
      const code = competitions[url.searchParams.get("competition") || "laliga"] || competitions.laliga;
      const homeName = (url.searchParams.get("home") || "").trim();
      const awayName = (url.searchParams.get("away") || "").trim();
      const rawDate = (url.searchParams.get("date") || "").trim();
      const dateKey = rawDate.replace(/[^0-9]/g, "").slice(0, 8);
      const cache = caches.default;
      // API-Ninjas y ESPN usan IDs distintos: resolver el evento de ESPN por equipos y fecha.
      if (homeName && awayName && /^\d{8}$/.test(dateKey)) {
        const boardResponse = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/" + code + "/scoreboard?dates=" + dateKey, {
          headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINITY/1.0)", "accept": "application/json" },
          cf: { cacheTtl: 60, cacheEverything: true }
        });
        if (!boardResponse.ok) return json({ error: "No se pudo localizar el partido en el calendario de estadísticas.", provider_status: boardResponse.status }, 502);
        const board = await boardResponse.json();
        const norm = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const sameTeam = (x, y) => { const nx = norm(x), ny = norm(y); return !!nx && !!ny && (nx === ny || nx.includes(ny) || ny.includes(nx)); };
        const event = (board.events || []).find(item => {
          const competition = (item.competitions || [])[0] || {};
          const competitors = competition.competitors || [];
          const h = competitors.find(team => team.homeAway === "home") || competitors[0] || {};
          const a = competitors.find(team => team.homeAway === "away") || competitors[1] || {};
          const eventDate = String(item.date || competition.date || "").replace(/[^0-9]/g, "").slice(0, 8);
          return eventDate === dateKey && sameTeam(h.team && (h.team.displayName || h.team.name), homeName) && sameTeam(a.team && (a.team.displayName || a.team.name), awayName);
        });
        if (event && /^\d{1,20}$/.test(String(event.id || ""))) id = String(event.id);
        else if (!/^\d{1,20}$/.test(id)) return json({ error: "No se ha encontrado el encuentro en el calendario de estadísticas." }, 404);
      }
      if (!/^\d{1,20}$/.test(id)) return json({ error: "Identificador de partido no válido." }, 400);
      const key = new Request("https://goalninety-cache.invalid/match-stats-" + code + "-" + id);
      const cached = await cache.match(key);
      if (cached) return cached;
      try {
        const upstream = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/" + code + "/summary?event=" + encodeURIComponent(id), { headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)", "accept": "application/json" }, cf: { cacheTtl: 30, cacheEverything: true } });
        if (!upstream.ok) return json({ error: "Las estadísticas del partido no están disponibles.", provider_status: upstream.status }, 502);
        const body = await upstream.json();
        const teams = body.boxscore && Array.isArray(body.boxscore.teams) ? body.boxscore.teams : [];
        const home = teams.find(t => t.team && t.team.homeAway === "home") || teams[0] || {};
        const away = teams.find(t => t.team && t.team.homeAway === "away") || teams[1] || {};
        const toMap = team => Object.fromEntries((Array.isArray(team.statistics) ? team.statistics : []).map(s => [String(s.name || s.label || ""), s.displayValue ?? s.value ?? "—"]));
        const hm = toMap(home), aw = toMap(away);
        const labels = [...new Set([...Object.keys(hm), ...Object.keys(aw)])];
        const stats = labels.map(label => ({ label: label.replace(/([A-Z])/g, " $1").trim(), home: hm[label] ?? "—", away: aw[label] ?? "—" }));
        const response = json({ available: stats.length > 0, stats }, 200, { "cache-control": "public, max-age=30" });
        await cache.put(key, response.clone());
        return response;
      } catch (error) {
        return json({ error: "No se pudieron consultar las estadísticas del partido.", detail: String(error && error.message || error).slice(0, 160) }, 502);
      }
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
      const team = url.searchParams.get("team");
      const requestedStatus = url.searchParams.get("status");
      const allowedStatuses = ["scheduled", "in_progress", "final", "postponed", "canceled", "suspended", "delayed"];
      const status = allowedStatuses.includes(requestedStatus) ? requestedStatus : "";
      const params = { league: "laliga", season: SEASON };
      if (team) params.team = team;
      if (status) params.status = status;
      const cacheKey = "matches-" + SEASON + "-" + (team || "all") + "-" + (status || "all");
      return api("/soccermatches", params, env, cacheKey);
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "Ruta no encontrada" }, 404);
    return env.ASSETS.fetch(request);
  }
};