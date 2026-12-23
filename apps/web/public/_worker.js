const API_ORIGIN = "https://relayroom-server.jzhu1415.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/health" ||
      url.pathname === "/mcp"
    ) {
      const targetUrl = new URL(url.pathname + url.search, API_ORIGIN);
      const proxiedRequest = new Request(targetUrl.toString(), request);
      return fetch(proxiedRequest);
    }
    return env.ASSETS.fetch(request);
  },
};
