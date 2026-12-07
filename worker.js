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
      const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const homeKey = normalize(home), awayKey = normalize(away);
      const result = { available: false, confirmed: false, channel: "", platform: "", note: "No hay una emisión concreta confirmada para este encuentro.", source: "", source_url: "" };

      // Emisión confirmada para Real Madrid - CA Osasuna (LaLiga, jornada 16).
      if (slug === "laliga" && /real madrid/.test(homeKey + " " + awayKey) && /osasuna/.test(homeKey + " " + awayKey)) {
        return json({
          available: true,
          confirmed: true,
          channel: "DAZN LaLiga",
          platform: "DAZN",
          note: "Emisión confirmada para este encuentro. En Movistar Plus+ está disponible en los diales 55/58 y en Orange TV en el 113. Para bares: LaLiga TV Bar.",
          source: "Guía de Movistar y Fútbol en la Tele",
          source_url: "https://www.movistar.es/tv/agenda-deportiva/calendario-laliga-futbol-partidos-televisados"
        }, 200, { "cache-control": "public, max-age=300" });
      }

      // Emisión ya verificada para este encuentro concreto.
      if (slug === "laliga" && /betis/.test(homeKey + " " + awayKey) && /racing/.test(homeKey + " " + awayKey)) {
        return json({
          available: true,
          confirmed: true,
          channel: "DAZN LaLiga",
          platform: "DAZN",
          note: "Emisión confirmada para este encuentro. En Movistar Plus+ está disponible en el dial 55 y en Orange TV en el 113.",
          source: "LaLiga Programación",
          source_url: "https://www.laligaprogramacion.com/equipos/r-racing-club"
        }, 200, { "cache-control": "public, max-age=300" });
      }

      // Emisión publicada para Real Betis - Deportivo Alavés (LaLiga 2026/27).
      if (slug === "laliga" && /betis/.test(homeKey + " " + awayKey) && /alaves/.test(homeKey + " " + awayKey)) {
        return json({
          available: true,
          confirmed: true,
          channel: "DAZN LaLiga",
          platform: "DAZN",
          note: "Emisión publicada para este encuentro. En Movistar Plus+ está disponible en el dial 55 y en Orange TV en el 113. Para bares: LaLiga TV Bar.",
          source: "Fútbol en la Tele",
          source_url: "https://www.futbolenlatv.es/equipo/real-betis"
        }, 200, { "cache-control": "public, max-age=300" });
      }

      // Guía partido a partido: solo marcamos como confirmado si la fuente
      // incluye ambos equipos en el mismo bloque y asigna una emisión concreta.
      if (slug === "laliga") {
        const sources = [
          { url: "https://www.laligaprogramacion.com/dazn/laliga", name: "LaLiga Programación" },
          { url: "https://www.laligaprogramacion.com/movistar/laliga", name: "LaLiga Programación" },
          { url: "https://www.movistar.es/tv/agenda-deportiva/calendario-laliga-futbol-televisados", name: "Guía de Movistar" }
        ];
        const aliases = value => {
          const key = normalize(value);
          const parts = key.split(" ").filter(Boolean);
          const list = [key];
          if (key.includes("real betis")) list.push("betis");
          if (key.includes("athletic club")) list.push("athletic");
          if (key.includes("atletico madrid")) list.push("atletico");
          if (key.includes("racing de santander")) list.push("racing santander", "racing club");
          if (key.includes("real sociedad")) list.push("real sociedad");
          if (key.includes("celta vigo")) list.push("celta");
          if (key.includes("espanyol")) list.push("espanol");
          if (parts.length > 2) list.push(parts.slice(-2).join(" "));
          return [...new Set(list.filter(Boolean))];
        };
        const homeAliases = aliases(home), awayAliases = aliases(away);
        for (const source of sources) {
          try {
            const upstream = await fetch(source.url, {
              headers: { "user-agent": "Mozilla/5.0 (compatible; GOALNINETY/1.0)", "accept": "text/html" },
              cf: { cacheTtl: 300, cacheEverything: true }
            });
            if (!upstream.ok) continue;
            const html = await upstream.text();
            const plain = html
              .replace(/<script[\s\S]*?<\/script>/gi, " ")
              .replace(/<style[\s\S]*?<\/style>/gi, " ")
              .replace(/<[^>]+>/g, " ")
              .replace(/&nbsp;|&#160;/gi, " ")
              .replace(/&amp;/gi, "&")
              .replace(/&quot;/gi, '"')
              .replace(/&#39;|&apos;/gi, "'")
              .replace(/\s+/g, " ");
            const text = normalize(plain);
            const positions = aliasesList => aliasesList.map(alias => ({ alias, index: text.indexOf(normalize(alias)) })).filter(item => item.index >= 0);
            const hp = positions(homeAliases), ap = positions(awayAliases);
            if (!hp.length || !ap.length) continue;
            let pair = null;
            for (const h of hp) for (const a of ap) {
              const distance = Math.abs(h.index - a.index);
              if (distance < 700 && (!pair || distance < pair.distance)) pair = { h, a, distance };
            }
            if (!pair) continue;
            const from = Math.max(0, Math.min(pair.h.index, pair.a.index) - 260);
            const to = Math.min(plain.length, Math.max(pair.h.index, pair.a.index) + 360);
            const snippet = text.slice(from, to);
            let channel = "", platform = "";
            if (/DAZN\s*EN\s*ABIERTO/i.test(snippet)) { channel = "DAZN EN ABIERTO"; platform = "DAZN"; }
            else if (/DAZN\s*LALIGA/i.test(snippet)) { channel = "DAZN LaLiga"; platform = "DAZN"; }
            else if (/\bDAZN\b/i.test(snippet)) { channel = "DAZN"; platform = "DAZN"; }
            else if (/MOVISTAR\s*LALIGA/i.test(snippet)) { channel = "Movistar LALIGA"; platform = "Movistar Plus+"; }
            else if (/LALIGA\s*TV\s*HYPERMOTION/i.test(snippet)) { channel = "LaLiga TV Hypermotion"; platform = "Varios operadores"; }
            if (!channel) continue;
            result.available = true;
            result.confirmed = true;
            result.channel = channel;
            result.platform = platform;
            result.note = "Emisión asignada a este encuentro según la guía de programación. Comprueba el paquete contratado y el dial de tu operador.";
            result.source = source.name;
            result.source_url = source.url;
            break;
          } catch (_) {}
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
      const normalize = value => String(value || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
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
    if (url.pathname === "/api/match-stats") {
      const id = (url.searchParams.get("id") || "").trim();
      const competitions = { laliga: "esp.1", premier: "eng.1", bundesliga: "ger.1", seriea: "ita.1", ligue1: "fra.1", champions: "uefa.champions" };
      const code = competitions[url.searchParams.get("competition") || "laliga"] || competitions.laliga;
      if (!/^\d{1,20}$/.test(id)) return json({ error: "Identificador de partido no válido." }, 400);
      const cache = caches.default;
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